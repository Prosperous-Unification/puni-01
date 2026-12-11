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
import { corj, settled, isSyntaxError, describeCause } from '@puni-monorepo/shared-failures';
import {
  afterRepositoryInstructions,
  agentEnvironment,
  agentVariableNames,
  isRecord,
  readRepositoryInstructions,
  roundPrompt,
  stopGroup,
  sessionVariables,
  isUnusableCommand,
} from './agent-processes.repository';
import { telemetryVariables } from './agent-telemetry.repository';
import { agentLaunch } from './bubblewrap.repository';
import {
  choiceSetters,
  type PuniAcpSessionChoices,
  sessionChoicesOf,
} from './acp-choices.repository';
import { permissionAnswer, PuniAcpToolGuard } from './acp-tool-guard.repository';
import { PuniAcpRoundFailed } from './failures';

export interface PuniAcpAgentSpec extends PuniAgentSpec {
  readonly command: string;
  readonly args?: readonly string[] | undefined;
  readonly mode?: string | undefined;
}

const authenticationRequired = -32000;

const cancelGraceMs = 3000;

/** Long enough to reply without the tool, short enough to stop an agent seeking a way round. */
export const afterDenialMs = 2 * 60 * 1000;

/** The last fenced `json` block, else `last` (the text after its last tool call) as JSON. */
function replyIn(text: string, last: string): { readonly reply: unknown } | undefined {
  const blocks = [...text.matchAll(/```json[^\S\n]*\n([\s\S]*?)```/gu)];
  for (const candidate of [blocks.at(-1)?.[1], last]) {
    if (candidate === undefined || candidate.trim() === '') continue;
    try {
      return { reply: JSON.parse(candidate) };
    } catch (cause) {
      if (!isSyntaxError(cause)) throw cause;
    }
  }
  return undefined;
}

function isSessionHandle(value: unknown): value is PuniSessionHandle {
  return typeof value === 'string' && value !== '';
}

function takesApiKey(method: AuthMethod): boolean {
  const wire: unknown = method;
  if (isRecord(wire) && wire['type'] === 'terminal') return false;
  return /api[-_]?key/iu.test(method.id) || (isRecord(method._meta) && 'api-key' in method._meta);
}

function valuesOf(option: SessionConfigOption): string[] {
  if (option.type !== 'select') return [];
  return option.options.flatMap((entry) =>
    'group' in entry ? entry.options.map((inner) => inner.value) : [entry.value],
  );
}

function isAborted(signal: AbortSignal): boolean {
  return signal.aborted;
}

/** Stops the agent's process group at the end: some agents do not exit when input closes. */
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
  const environment = agentEnvironment(round.ambient, {
    agentOwn: agentVariableNames(agent, profile),
    workspace: round.workspace.environment,
    added: { ...sessionVariables(round.session), ...telemetryVariables(round.telemetry) },
  });
  const launch = agentLaunch(round, command, { kept: [], readable: [] }, environment['PATH']);
  if ('blocked' in launch) return { kind: 'blocked', by: launch.blocked };
  let child;
  try {
    child = Bun.spawn([...launch.argvOf(args)], {
      cwd: round.workspace.directory,
      env: environment,
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
      detached: true,
    });
  } catch (cause) {
    if (isUnusableCommand(cause)) return { kind: 'blocked', by: { kind: 'agentCommand', command } };
    throw cause;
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
      } catch (cause) {
        // The agent has ended; the connection sees its output close, and the round's failure says why.
        stderrTail += `\npuni could not write to the agent: ${describeCause(cause)}`;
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
    // A cancel the agent does not take still ends the turn: its process group is stopped below.
    void settled(context.notify(methods.agent.session.cancel, { sessionId: turn.sessionId }));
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
          if (context !== undefined) {
            void settled(
              context.notify(methods.agent.session.cancel, { sessionId: turn.sessionId }),
            );
          }
        }
      }
    });

  /** An agent may answer an alias with the model it stands for. */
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

  const choose = async (
    connection: ClientContext,
    options: readonly SessionConfigOption[],
    category: string,
    value: string,
  ): Promise<readonly SessionConfigOption[]> => {
    const option = options.find((candidate) => candidate.category === category);
    const offered = choices.get(category);
    const setter = choiceSetters.get(category);
    if (option === undefined && offered !== undefined && setter !== undefined) {
      if (!offered.includes(value)) {
        throw new PuniAcpRoundFailed({
          details: {
            reason: `${name} has no ${category} ${value}; it offers ${offered.join(', ')}`,
          },
        });
      }
      await connection.request(setter.method, { sessionId: turn.sessionId, [setter.key]: value });
      return options;
    }
    if (option === undefined) {
      throw new PuniAcpRoundFailed({
        details: { reason: `${name} offers no ${category} option to set ${value} with` },
      });
    }
    const values = valuesOf(option);
    if (!values.includes(value)) {
      throw new PuniAcpRoundFailed({
        details: { reason: `${name} has no ${category} ${value}; it offers ${values.join(', ')}` },
      });
    }
    if (option.type === 'select' && option.currentValue === value) return options;
    const set = await connection.request(methods.agent.session.setConfigOption, {
      sessionId: turn.sessionId,
      configId: option.id,
      value,
    });
    return set.configOptions;
  };

  const open = async (connection: ClientContext, init: InitializeResponse) => {
    const cwd = round.workspace.directory;
    if (round.conversation.kind === 'continuing') {
      const sessionId = round.conversation.session;
      const capabilities = init.agentCapabilities;
      try {
        if (isRecord(capabilities?.sessionCapabilities?.resume)) {
          const resumed = await connection.request(methods.agent.session.resume, {
            sessionId,
            cwd,
          });
          choices = sessionChoicesOf(resumed);
          return { sessionId, options: resumed.configOptions ?? [], fresh: false };
        }
        if (capabilities?.loadSession === true) {
          const loaded = await connection.request(methods.agent.session.load, {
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
    const opened = await connection.request(methods.agent.session.new, { cwd, mcpServers: [] });
    if (!isSessionHandle(opened.sessionId)) {
      throw new PuniAcpRoundFailed({ details: { reason: `${name} named no session` } });
    }
    await round.rememberSession(opened.sessionId);
    choices = sessionChoicesOf(opened);
    return { sessionId: opened.sessionId, options: opened.configOptions ?? [], fresh: true };
  };

  const converse = async (connection: ClientContext): Promise<PuniAdapterRoundOutcome> => {
    context = connection;
    const init = await connection.request(methods.agent.initialize, {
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
      await connection.request(methods.agent.authenticate, {
        methodId: method.id,
        _meta: { 'api-key': secret },
      });
    }
    const session = await open(connection, init);
    turn.sessionId = session.sessionId;
    const { model, effort } = profile.model;
    let options = await choose(connection, session.options, 'model', model);
    if (effort !== undefined) options = await choose(connection, options, 'thought_level', effort);
    if (profile.agent.mode !== undefined)
      options = await choose(connection, options, 'mode', profile.agent.mode);
    const asked = roundPrompt(
      session.fresh
        ? { ...round, conversation: { kind: 'opening', id: round.conversation.id } }
        : round,
    );
    const prompt = session.fresh
      ? afterRepositoryInstructions(asked, readRepositoryInstructions(round.workspace.directory))
      : asked;
    if (signal.aborted) return { kind: 'cancelled' };
    turn.prompting = true;
    const response = await connection.request(methods.agent.session.prompt, {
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
    if (isAborted(signal)) return { kind: 'cancelled' };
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
    if (cause instanceof PuniAcpRoundFailed)
      return { kind: 'failed', reason: cause.details.reason };
    if (isAborted(signal)) return { kind: 'cancelled' };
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
    const message = describeCause(cause);
    return {
      kind: 'failed',
      reason: `${name}: ${message}${stderrTail.trim() === '' ? '' : `; its stderr ends: ${corj.scrubText(stderrTail.trim())}`}`,
    };
  } finally {
    signal.removeEventListener('abort', onAbort);
    clearTimeout(killer);
    clearTimeout(afterDenial);
    await stopGroup(pid, exited);
  }
}
