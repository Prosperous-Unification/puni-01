import { createHash } from 'node:crypto';
import type {
  PuniAgentAdapter,
  PuniAgentProfile,
  PuniAdapterRoundRequest,
  PuniAgentSpec,
  PuniObservedLogin,
  PuniAdapterRoundOutcome,
  PuniSecretUse,
  PuniSessionAttributes,
  PuniSessionHandle,
  PuniToolPermissions,
} from '@puni-monorepo/shared-ports';
import {
  agentEnvironment,
  agentVariableNames,
  allowedKinds,
  isRecord,
  readRepositoryInstructions,
  roundPrompt,
  sessionHeaders,
  sessionNamed,
  sessionVariables,
  shellProblem,
  stopGroup,
  stopOnAbort,
  processAmbientNames,
  isUnusableCommand,
} from './agent-processes.repository';
import { claudeTelemetryVariables } from './agent-telemetry.repository';
import { runAwaited } from './bun-process-runner.repository';
import { accountOf } from './login-account.repository';
import { corj, isSyntaxError } from '@puni-monorepo/shared-failures';

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** Claude takes only a UUID, so any other id becomes one made from its SHA-256. */
export function claudeSessionOf(id: string): PuniSessionHandle {
  if (uuidPattern.test(id)) return sessionNamed(id);
  const hex = createHash('sha256').update(id).digest('hex');
  const variant = ((Number.parseInt(hex.slice(16, 17), 16) & 0x3) | 0x8).toString(16);
  return sessionNamed(
    `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`,
  );
}

export interface PuniClaudeCliAgentSpec extends PuniAgentSpec {
  readonly command?: string | undefined;
}

const toolsByKind: Readonly<Record<keyof PuniToolPermissions, readonly string[]>> = {
  read: ['Read', 'Glob', 'Grep'],
  edit: ['Edit', 'Write', 'NotebookEdit'],
  execute: ['Bash'],
  fetch: ['WebFetch', 'WebSearch'],
};

const variableOfUse: ReadonlyMap<PuniSecretUse, string> = new Map([
  ['apiKey', 'ANTHROPIC_API_KEY'],
  ['subscriptionToken', 'CLAUDE_CODE_OAUTH_TOKEN'],
  ['bearerToken', 'ANTHROPIC_AUTH_TOKEN'],
]);

/**
 * `--setting-sources ''` keeps the operator's settings, hooks and CLAUDE.md out of a round, so the
 * repository's AGENTS.md goes in as part of the system prompt instead.
 */
function appendedInstructions(agents: string | undefined): readonly string[] {
  return agents === undefined ? [] : ['--append-system-prompt', agents];
}

function credentialVariables(
  profile: PuniAgentProfile,
  secret: string | undefined,
): Record<string, string> {
  const added: Record<string, string> = {};
  const { credential, endpoint } = profile;
  if (credential.source === 'secret' && secret !== undefined) {
    added[variableOfUse.get(credential.use) ?? 'ANTHROPIC_API_KEY'] = secret;
  }
  if (credential.source === 'cloudIdentity') {
    if (credential.cloud === 'aws') added['CLAUDE_CODE_USE_BEDROCK'] = '1';
    if (credential.cloud === 'gcp') added['CLAUDE_CODE_USE_VERTEX'] = '1';
  }
  if (endpoint.kind === 'gateway') added['ANTHROPIC_BASE_URL'] = endpoint.baseUrl;
  return added;
}

function claudeSessionVariables(
  session: PuniSessionAttributes,
  endpoint: PuniAgentProfile['endpoint'],
): Record<string, string> {
  const headers = Object.entries(sessionHeaders(session, endpoint)).map(
    ([name, value]) => `${name}: ${value}`,
  );
  return {
    ...sessionVariables(session),
    ...(headers.length === 0 ? {} : { ANTHROPIC_CUSTOM_HEADERS: headers.join('\n') }),
  };
}

const statusTimeoutMs = 30_000;

function billingOf(authMethod: unknown): PuniObservedLogin['billing'] | undefined {
  if (authMethod === 'claude.ai' || authMethod === 'oauth_token') return 'subscription';
  if (authMethod === 'api_key' || authMethod === 'third_party') return 'metered';
  return undefined;
}

/** The `modelUsage` entry that wrote the most output tokens. */
function answeringModel(ending: Readonly<Record<string, unknown>>): string | undefined {
  const used = ending['modelUsage'];
  if (!isRecord(used)) return undefined;
  const written = (model: string): number => {
    const usage = used[model];
    return isRecord(usage) && typeof usage['outputTokens'] === 'number' ? usage['outputTokens'] : 0;
  };
  return Object.keys(used).toSorted((left, right) => written(right) - written(left))[0];
}

function erroredWith(text: string, profile: PuniAgentProfile): PuniAdapterRoundOutcome {
  if (/not logged in|please run \/login|invalid api key|oauth token has expired/iu.test(text)) {
    return {
      kind: 'blocked',
      by: {
        kind: 'login',
        expected: 'a Claude Code login',
        found: undefined,
        how: 'sign in with claude /login, or give the profile a token from claude setup-token',
      },
    };
  }
  if (/usage limit|rate limit|limit reached|overloaded/iu.test(text)) {
    return { kind: 'blocked', by: { kind: 'quota' } };
  }
  return {
    kind: 'failed',
    reason: `claude: ${corj.scrubText(text.slice(0, 500))} (model ${profile.model.model})`,
  };
}

function isAborted(signal: AbortSignal): boolean {
  return signal.aborted;
}

interface ClaudeRun {
  readonly ending: Readonly<Record<string, unknown>> | undefined;
  readonly stderr: string;
  readonly code: number;
}

/** User settings are left out and the environment allow-listed: the profile's credential rules. */
export function createClaudeCliAgent(): PuniAgentAdapter<PuniClaudeCliAgentSpec> {
  const commandOf = (profile: PuniAgentProfile<PuniClaudeCliAgentSpec>) =>
    profile.agent.command ?? 'claude';

  /** The prompt goes on standard input: Linux refuses an argument over 128 KiB. */
  async function run(
    round: PuniAdapterRoundRequest<PuniClaudeCliAgentSpec>,
    args: readonly string[],
    prompt: string,
    environment: Readonly<Record<string, string>>,
    signal: AbortSignal,
  ): Promise<ClaudeRun | 'missing'> {
    let child;
    try {
      child = Bun.spawn([commandOf(round.profile), ...args], {
        cwd: round.workspace.directory,
        env: environment,
        stdin: new Blob([prompt]),
        stdout: 'pipe',
        stderr: 'pipe',
        detached: true,
      });
    } catch (cause) {
      if (isUnusableCommand(cause)) return 'missing';
      throw cause;
    }
    const unwatch = stopOnAbort(child, signal);
    try {
      await round.rememberProcess(child.pid);
    } catch (cause) {
      unwatch();
      await stopGroup(child.pid, child.exited);
      throw cause;
    }
    let ending: Readonly<Record<string, unknown>> | undefined;
    let buffered = '';
    const decoder = new TextDecoder();
    const take = (line: string) => {
      if (line.trim() === '') return;
      let event: unknown;
      try {
        event = JSON.parse(line);
      } catch (cause) {
        // A line that is no JSON is the agent's own output, not an event.
        if (isSyntaxError(cause)) return;
        throw cause;
      }
      if (!isRecord(event)) return;
      if (event['type'] === 'result') ending = event;
      if (event['type'] === 'assistant' && isRecord(event['message'])) {
        const content = event['message']['content'];
        for (const part of Array.isArray(content) ? content : []) {
          if (!isRecord(part)) continue;
          if (part['type'] === 'text' && typeof part['text'] === 'string') {
            round.reportProgress({ kind: 'text', text: part['text'] });
          }
          if (part['type'] === 'tool_use' && typeof part['name'] === 'string') {
            round.reportProgress({ kind: 'tool', text: part['name'] });
          }
        }
      }
    };
    for await (const chunk of child.stdout) {
      buffered += decoder.decode(chunk, { stream: true });
      const lines = buffered.split('\n');
      buffered = lines.pop() ?? '';
      for (const line of lines) take(line);
    }
    take(buffered);
    const code = await child.exited;
    unwatch();
    const stderr = await new Response(child.stderr).text();
    return { ending, stderr, code };
  }

  return {
    strategy: 'cli',
    agent: 'claude',
    continuation: 'chosenId',
    readSpec(value) {
      if (!isRecord(value)) return { problem: 'its agent is not an object' };
      const { strategy, agent, command } = value;
      if (strategy !== 'cli' || agent !== 'claude')
        return { problem: 'its agent is not cli claude' };
      if (command !== undefined && (typeof command !== 'string' || command === '')) {
        return { problem: 'its claude command is not a command' };
      }
      return {
        value: { strategy, agent, ...(command === undefined ? {} : { command }) },
      };
    },
    readModel(value) {
      if (!isRecord(value) || typeof value['model'] !== 'string' || value['model'] === '') {
        return { problem: 'names no model for claude, such as sonnet or opus' };
      }
      const { effort } = value;
      if (effort !== undefined && (typeof effort !== 'string' || effort === '')) {
        return { problem: 'names an effort that is not a level, such as low or high' };
      }
      return {
        value: {
          model: value['model'],
          ...(effort === undefined ? {} : { effort }),
        },
      };
    },
    ambientNames: (profile) => processAmbientNames('claude', profile),
    readPermissions(tools) {
      const problem = shellProblem(tools);
      return problem === undefined ? { value: tools } : { problem };
    },
    async observeLogin(profile, ambient) {
      const { credential } = profile;
      if (credential.source === 'secret') {
        return {
          kind: 'observed',
          login: {
            billing: credential.use === 'subscriptionToken' ? 'subscription' : 'metered',
            method: credential.use,
          },
        };
      }
      if (credential.source === 'cloudIdentity') {
        return {
          kind: 'observed',
          login: { billing: 'metered', method: credential.cloud },
        };
      }
      const environment = agentEnvironment(ambient, {
        agentOwn: agentVariableNames('claude', profile),
        added: credentialVariables(profile, undefined),
      });
      const status = await runAwaited([commandOf(profile), 'auth', 'status', '--json'], {
        env: environment,
        timeoutMs: statusTimeoutMs,
      });
      if (status === 'unstarted') {
        return { kind: 'blocked', by: { kind: 'agentCommand', command: commandOf(profile) } };
      }
      let reading: unknown;
      try {
        reading = JSON.parse(status.stdout);
      } catch (cause) {
        if (!isSyntaxError(cause)) throw cause;
        reading = undefined;
      }
      const method = isRecord(reading) ? reading['authMethod'] : undefined;
      const billing = billingOf(method);
      if (billing === undefined || typeof method !== 'string') {
        return {
          kind: 'blocked',
          by: {
            kind: 'login',
            expected: 'a Claude Code login',
            found: typeof method === 'string' ? method : undefined,
            how: 'sign in with claude /login on this host',
          },
        };
      }
      const account = accountOf(isRecord(reading) ? reading['email'] : undefined);
      return { kind: 'observed', login: { billing, method, ...account } };
    },
    async performRound(round, signal) {
      if (signal.aborted) return { kind: 'cancelled' };
      const { profile } = round;
      const secret = await round.credential();
      const environment = agentEnvironment(round.ambient, {
        agentOwn: agentVariableNames('claude', profile),
        workspace: round.workspace.environment,
        added: {
          ...claudeSessionVariables(round.session, profile.endpoint),
          ...claudeTelemetryVariables(round.telemetry),
          ...credentialVariables(profile, secret),
        },
      });
      const tools = allowedKinds(profile.permissions.tools).flatMap((kind) => toolsByKind[kind]);
      const common = [
        '-p',
        '--output-format',
        'stream-json',
        '--verbose',
        '--json-schema',
        JSON.stringify(round.replySchema),
        '--model',
        profile.model.model,
        ...(profile.model.effort === undefined ? [] : ['--effort', profile.model.effort]),
        '--permission-mode',
        'dontAsk',
        '--allowedTools',
        tools.join(','),
        '--setting-sources',
        '',
        ...appendedInstructions(readRepositoryInstructions(round.workspace.directory)),
      ];
      const opening = async (ask: PuniAdapterRoundRequest['ask']) => {
        const session = claudeSessionOf(round.conversation.id);
        await round.rememberSession(session);
        return run(
          round,
          [...common, '--session-id', session],
          roundPrompt({ ...round, ask }),
          environment,
          signal,
        );
      };
      let answered =
        round.conversation.kind === 'continuing'
          ? await run(
              round,
              [...common, '--resume', round.conversation.session],
              roundPrompt(round),
              environment,
              signal,
            )
          : await opening(round.ask);
      if (answered !== 'missing' && answered.ending === undefined && answered.code !== 0) {
        if (/already in use/u.test(answered.stderr)) {
          answered = await run(
            round,
            [...common, '--resume', claudeSessionOf(round.conversation.id)],
            roundPrompt({
              ...round,
              ask: { kind: 'unfinished' },
              conversation: {
                kind: 'continuing',
                id: round.conversation.id,
                session: claudeSessionOf(round.conversation.id),
              },
            }),
            environment,
            signal,
          );
        } else if (/no conversation found/iu.test(answered.stderr)) {
          answered = await opening({ kind: 'task' });
        }
      }
      if (answered === 'missing') {
        return { kind: 'blocked', by: { kind: 'agentCommand', command: commandOf(profile) } };
      }
      const { ending, stderr, code } = answered;
      if (ending === undefined) {
        if (isAborted(signal)) return { kind: 'cancelled' };
        if (/json-schema is not a valid json schema/iu.test(stderr)) {
          return {
            kind: 'unsupported',
            what: 'replySchema',
            reason: corj.scrubText(stderr.trim().slice(0, 500)),
          };
        }
        return erroredWith(stderr.trim() || `claude exited ${String(code)}`, profile);
      }
      const text = typeof ending['result'] === 'string' ? ending['result'] : '';
      if (ending['is_error'] === true) return erroredWith(text, profile);
      const usage = isRecord(ending['usage']) ? ending['usage'] : {};
      const receipt = {
        model: answeringModel(ending) ?? profile.model.model,
        login: { billing: 'unknown', method: 'claude' } satisfies PuniObservedLogin,
        usage: {
          ...(typeof usage['input_tokens'] === 'number'
            ? { inputTokens: usage['input_tokens'] }
            : {}),
          ...(typeof usage['output_tokens'] === 'number'
            ? { outputTokens: usage['output_tokens'] }
            : {}),
          ...(typeof ending['total_cost_usd'] === 'number'
            ? { costUsd: ending['total_cost_usd'] }
            : {}),
        },
      };
      if (ending['structured_output'] === undefined) return { kind: 'unreadable', text, receipt };
      return { kind: 'replied', reply: ending['structured_output'], receipt };
    },
  };
}
