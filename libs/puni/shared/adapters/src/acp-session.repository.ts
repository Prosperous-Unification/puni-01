import {
  type AuthMethod,
  type ClientContext,
  client,
  type InitializeResponse,
  methods,
  ndJsonStream,
  PROTOCOL_VERSION,
  RequestError,
  type SessionConfigOption,
} from '@agentclientprotocol/sdk';
import type {
  PuniAdapterRoundRequest,
  PuniAgentSpec,
  PuniObservedLogin,
  PuniAdapterRoundOutcome,
  PuniSessionHandle,
} from '@puni-monorepo/shared-ports';
import {
  agentEnvironment,
  agentVariables,
  isRecord,
  roundPrompt,
  stopGroup,
  sessionVariables,
} from './agent-processes.repository';
import { telemetryVariables } from './agent-telemetry.repository';
import {
  choiceSetters,
  type PuniAcpSessionChoices,
  sessionChoicesOf,
} from './acp-choices.repository';
import { permissionAnswer, PuniAcpToolGuard } from './acp-tool-guard.repository';

/**
 * A profile's agent reached over ACP: `agent` names it, and `command` with `args` starts it as an
 * ACP agent over stdio, such as `bunx @agentclientprotocol/claude-agent-acp`; `mode`, when given,
 * is the value of the session's `mode` option it works in.
 */
export interface PuniAcpAgentSpec extends PuniAgentSpec {
  readonly command: string;
  readonly args?: readonly string[] | undefined;
  readonly mode?: string | undefined;
}

/** The JSON-RPC code an ACP agent answers with when it has no login: `Authentication required`. */
const authenticationRequired = -32000;

/** How long an agent is given to end its turn after `session/cancel` before it is killed. */
const cancelGraceMs = 3000;

/**
 * How long an agent's turn goes on after puni first denies it a tool before puni cancels it: long
 * enough to reply without the tool, short enough that an agent searching for a way around the
 * denial stops long before its round's timeout.
 */
export const afterDenialMs = 2 * 60 * 1000;

/**
 * The reply in an agent's final `text`: the last fenced `json` block, or else the whole of
 * `last`, the text after its last tool call, when it parses as JSON.
 */
export function replyIn(text: string, last: string): { readonly reply: unknown } | undefined {
  const blocks = [...text.matchAll(/```json[^\S\n]*\n([\s\S]*?)```/gu)];
  for (const candidate of [blocks.at(-1)?.[1], last]) {
    if (candidate === undefined || candidate.trim() === '') continue;
    try {
      return { reply: JSON.parse(candidate) };
    } catch {
      continue;
    }
  }
  return undefined;
}

/** Whether `value` names a session: a string that is not empty. */
function isSessionHandle(value: unknown): value is PuniSessionHandle {
  return typeof value === 'string' && value !== '';
}

/** Whether an auth method is one puni may pass an API key to: not a terminal, and keyed. */
function takesApiKey(method: AuthMethod): boolean {
  const wire: unknown = method;
  if (isRecord(wire) && wire['type'] === 'terminal') return false;
  return /api[-_]?key/iu.test(method.id) || (isRecord(method._meta) && 'api-key' in method._meta);
}

/** Every value a select option offers, its groups flattened. */
function valuesOf(option: SessionConfigOption): string[] {
  if (option.type !== 'select') return [];
  return option.options.flatMap((entry) =>
    'group' in entry ? entry.options.map((inner) => inner.value) : [entry.value],
  );
}

/** Whether `signal` has stopped the round, read when asked, not when the round began. */
function stopped(signal: AbortSignal): boolean {
  return signal.aborted;
}

/** A round ends here with `outcome`: the conversation stops at once. */
class RoundEnded extends Error {
  readonly outcome: PuniAdapterRoundOutcome;

  constructor(outcome: PuniAdapterRoundOutcome) {
    super(`the round ended ${outcome.kind}`);
    this.outcome = outcome;
  }
}

/**
 * Performs `round` with the ACP agent its profile names: starts the agent in its own process
 * group in the run's workspace with an allow-listed environment; initializes offering no
 * terminal, file system or terminal login, so the agent works with its own tools; authenticates
 * with an API key only when the profile's credential is a secret; resumes or loads the round's
 * session when the agent can, and opens a new one carrying the whole task when it cannot; sets
 * model, effort and mode through the session's config options found by category, or else through
 * `session/set_model` and `session/set_mode` (see {@link PuniAcpSessionChoices}); prompts once,
 * streaming the agent's text as progress and answering its permission requests by the profile's
 * tool permissions; fails the round, cancelling its turn, when the agent completes a forbidden
 * tool puni did not allow (see {@link PuniAcpToolGuard}), and names the denial when the agent ends its
 * turn on one, or is still working `denialGraceMs` after the first, when puni cancels the turn;
 * cancels the turn when `signal` aborts; and stops the agent's process group
 * at the end, since some agents do not exit when their input closes.
 */
export async function performAcpRound(
  round: PuniAdapterRoundRequest<PuniAcpAgentSpec>,
  signal: AbortSignal,
  denialGraceMs: number = afterDenialMs,
): Promise<PuniAdapterRoundOutcome> {
  if (signal.aborted) return { kind: 'cancelled' };
  const { profile } = round;
  const { agent, command, args = [] } = profile.agent;
  const name = `acp ${agent}`;
  if (profile.endpoint.kind === 'gateway') {
    return { kind: 'failed', reason: `${name} has no gateway endpoint; ACP names none` };
  }
  const secret = await round.credential();
  let child;
  try {
    child = Bun.spawn([command, ...args], {
      cwd: round.workspace.directory,
      env: agentEnvironment(
        round.ambient,
        agentVariables(agent, profile),
        round.workspace.environment,
        { ...sessionVariables(round.session), ...telemetryVariables(round.telemetry) },
      ),
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
      detached: true,
    });
  } catch {
    return { kind: 'blocked', by: { kind: 'agentCommand', command } };
  }
  const { pid, stdin, stdout, stderr, exited } = child;
  await round.rememberProcess(pid);
  let stderrTail = '';
  void (async () => {
    const decoder = new TextDecoder();
    for await (const chunk of stderr) {
      stderrTail = (stderrTail + decoder.decode(chunk, { stream: true })).slice(-1000);
    }
  })();
  const output = new WritableStream<Uint8Array>({
    write(chunk) {
      try {
        void stdin.write(chunk);
        void stdin.flush();
      } catch {
        // The agent has ended; the connection sees its output close.
      }
    },
    close() {
      void stdin.end();
    },
  });

  const turn = { sessionId: '', prompting: false, text: '', last: '' };
  const guard = new PuniAcpToolGuard(profile.permissions.tools);
  let killer: ReturnType<typeof setTimeout> | undefined;
  let afterDenial: ReturnType<typeof setTimeout> | undefined;
  let overstayed = false;
  let context: ClientContext | undefined;
  const cancelTurn = () => {
    if (context === undefined || !turn.prompting) {
      void stopGroup(pid, exited);
      return;
    }
    void context
      .notify(methods.agent.session.cancel, { sessionId: turn.sessionId })
      .catch(() => undefined);
    killer ??= setTimeout(() => {
      void stopGroup(pid, exited);
    }, cancelGraceMs);
  };
  const onAbort = cancelTurn;
  signal.addEventListener('abort', onAbort, { once: true });

  const app = client({ name: 'puni' })
    .onRequest(methods.client.session.requestPermission, ({ params }) => {
      const { allowed, response } = permissionAnswer(params, profile.permissions.tools);
      const label = `${params.toolCall.kind ?? 'unknown'}: ${params.toolCall.title ?? ''}`;
      guard.answered(params.toolCall.toolCallId, allowed, label);
      if (!allowed) {
        afterDenial ??= setTimeout(() => {
          overstayed = true;
          round.reportProgress({
            kind: 'permission',
            text: `cancelled: still working ${String(denialGraceMs / 1000)} s after puni denied ${label}`,
          });
          cancelTurn();
        }, denialGraceMs);
      }
      round.reportProgress({
        kind: 'permission',
        text: `${allowed ? 'allowed' : 'denied'} ${label}`,
      });
      return response;
    })
    .onNotification(methods.client.session.update, ({ params }) => {
      if (!turn.prompting || params.sessionId !== turn.sessionId) return;
      const { update } = params;
      if (update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text') {
        turn.text += update.content.text;
        turn.last += update.content.text;
        round.reportProgress({ kind: 'text', text: update.content.text });
      }
      if (update.sessionUpdate === 'tool_call') {
        turn.last = '';
        round.reportProgress({ kind: 'tool', text: update.title });
      }
      if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
        const breach = guard.reported(update);
        if (breach !== undefined) {
          round.reportProgress({ kind: 'permission', text: `breach: ${breach}` });
          void context
            ?.notify(methods.agent.session.cancel, { sessionId: turn.sessionId })
            .catch(() => undefined);
        }
      }
    });

  /**
   * The receipt of a turn that answered `response`: the model the agent's own model option says it
   * set, when it says, as an agent may answer an alias with the model it stands for; else the
   * profile's.
   */
  const receiptOf = (response: unknown, options: readonly SessionConfigOption[]) => {
    const usage = isRecord(response) && isRecord(response['usage']) ? response['usage'] : {};
    const set = options.find((option) => option.category === 'model');
    const named =
      set?.type === 'select' && typeof set.currentValue === 'string' && set.currentValue !== ''
        ? set.currentValue
        : profile.model.model;
    return {
      model: named,
      login: { billing: 'unknown', method: `acp:${agent}` } satisfies PuniObservedLogin,
      usage: {
        ...(typeof usage['inputTokens'] === 'number' ? { inputTokens: usage['inputTokens'] } : {}),
        ...(typeof usage['outputTokens'] === 'number'
          ? { outputTokens: usage['outputTokens'] }
          : {}),
      },
    };
  };

  let choices: PuniAcpSessionChoices = new Map();

  /**
   * The session's option of `category` is set to `value`, from `options` as they stand, or else
   * through the session's {@link PuniAcpSessionChoices} of that category.
   */
  const choose = async (
    ctx: ClientContext,
    options: readonly SessionConfigOption[],
    category: string,
    value: string,
  ): Promise<readonly SessionConfigOption[]> => {
    const option = options.find((candidate) => candidate.category === category);
    const offered = choices.get(category);
    const setter = choiceSetters.get(category);
    if (option === undefined && offered !== undefined && setter !== undefined) {
      if (!offered.includes(value)) {
        throw new RoundEnded({
          kind: 'failed',
          reason: `${name} has no ${category} ${value}; it offers ${offered.join(', ')}`,
        });
      }
      await ctx.request(setter.method, { sessionId: turn.sessionId, [setter.key]: value });
      return options;
    }
    if (option === undefined) {
      throw new RoundEnded({
        kind: 'failed',
        reason: `${name} offers no ${category} option to set ${value} with`,
      });
    }
    const values = valuesOf(option);
    if (!values.includes(value)) {
      throw new RoundEnded({
        kind: 'failed',
        reason: `${name} has no ${category} ${value}; it offers ${values.join(', ')}`,
      });
    }
    if (option.type === 'select' && option.currentValue === value) return options;
    const set = await ctx.request(methods.agent.session.setConfigOption, {
      sessionId: turn.sessionId,
      configId: option.id,
      value,
    });
    return set.configOptions;
  };

  /** Opens the round's session: the one it continues where the agent can, else a new one. */
  const open = async (ctx: ClientContext, init: InitializeResponse) => {
    const cwd = round.workspace.directory;
    if (round.conversation.kind === 'continuing') {
      const sessionId = round.conversation.session;
      const capabilities = init.agentCapabilities;
      try {
        if (isRecord(capabilities?.sessionCapabilities?.resume)) {
          const resumed = await ctx.request(methods.agent.session.resume, { sessionId, cwd });
          choices = sessionChoicesOf(resumed);
          return { sessionId, options: resumed.configOptions ?? [], fresh: false };
        }
        if (capabilities?.loadSession === true) {
          const loaded = await ctx.request(methods.agent.session.load, {
            sessionId,
            cwd,
            mcpServers: [],
          });
          choices = sessionChoicesOf(loaded);
          return { sessionId, options: loaded.configOptions ?? [], fresh: false };
        }
      } catch (cause) {
        if (cause instanceof RequestError && cause.code === authenticationRequired) throw cause;
      }
    }
    const opened = await ctx.request(methods.agent.session.new, { cwd, mcpServers: [] });
    if (!isSessionHandle(opened.sessionId)) {
      throw new RoundEnded({ kind: 'failed', reason: `${name} named no session` });
    }
    await round.rememberSession(opened.sessionId);
    choices = sessionChoicesOf(opened);
    return { sessionId: opened.sessionId, options: opened.configOptions ?? [], fresh: true };
  };

  const converse = async (ctx: ClientContext): Promise<PuniAdapterRoundOutcome> => {
    context = ctx;
    const init = await ctx.request(methods.agent.initialize, {
      protocolVersion: PROTOCOL_VERSION,
      clientCapabilities: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
        auth: { terminal: false },
      },
    });
    if (profile.credential.source === 'secret') {
      const method = (init.authMethods ?? []).find(takesApiKey);
      if (method === undefined || secret === undefined) {
        return {
          kind: 'blocked',
          by: {
            kind: 'login',
            expected: `an API key method of ${name}`,
            found:
              (init.authMethods ?? []).map((candidate) => candidate.id).join(', ') || undefined,
            how: `use a host login for ${name}, or an agent that takes an API key over ACP`,
          },
        };
      }
      await ctx.request(methods.agent.authenticate, {
        methodId: method.id,
        _meta: { 'api-key': secret },
      });
    }
    const session = await open(ctx, init);
    turn.sessionId = session.sessionId;
    const { model, effort } = profile.model;
    let options = await choose(ctx, session.options, 'model', model);
    if (effort !== undefined) options = await choose(ctx, options, 'thought_level', effort);
    if (profile.agent.mode !== undefined)
      options = await choose(ctx, options, 'mode', profile.agent.mode);
    const prompt = roundPrompt(
      session.fresh
        ? { ...round, conversation: { kind: 'opening', id: round.conversation.id } }
        : round,
    );
    if (signal.aborted) return { kind: 'cancelled' };
    turn.prompting = true;
    const response = await ctx.request(methods.agent.session.prompt, {
      sessionId: turn.sessionId,
      prompt: [
        {
          type: 'text',
          text: `${prompt}\n\nEnd your final message with that JSON value in a fenced json block.`,
        },
      ],
    });
    turn.prompting = false;
    clearTimeout(afterDenial);
    if (guard.breach !== undefined) return { kind: 'failed', reason: `${name} ${guard.breach}` };
    if (stopped(signal)) return { kind: 'cancelled' };
    if (overstayed) {
      return {
        kind: 'failed',
        reason: `${name} was still working ${String(denialGraceMs / 1000)} s after puni denied ${guard.denied.join('; ')}, which its profile forbids, so puni cancelled its turn`,
      };
    }
    if (response.stopReason === 'cancelled') {
      return {
        kind: 'failed',
        reason:
          guard.denied.length === 0
            ? `${name} cancelled its turn itself`
            : `${name} ended its turn when puni denied ${guard.denied.join('; ')}`,
      };
    }
    const receipt = receiptOf(response, options);
    const found = replyIn(turn.text, turn.last);
    if (found === undefined) return { kind: 'unreadable', text: turn.text, receipt };
    return { kind: 'replied', reply: found.reply, receipt };
  };

  try {
    return await app.connectWith(ndJsonStream(output, stdout), converse);
  } catch (cause) {
    if (cause instanceof RoundEnded) return cause.outcome;
    if (stopped(signal)) return { kind: 'cancelled' };
    if (cause instanceof RequestError && cause.code === authenticationRequired) {
      return {
        kind: 'blocked',
        by: {
          kind: 'login',
          expected: `a login of ${name}`,
          found: undefined,
          how: `sign in to ${agent} on this host, or give the profile an API key secret`,
        },
      };
    }
    const message = cause instanceof Error ? cause.message : String(cause);
    return {
      kind: 'failed',
      reason: `${name}: ${message}${stderrTail.trim() === '' ? '' : `; its stderr ends: ${stderrTail.trim()}`}`,
    };
  } finally {
    signal.removeEventListener('abort', onAbort);
    clearTimeout(killer);
    clearTimeout(afterDenial);
    await stopGroup(pid, exited);
  }
}
