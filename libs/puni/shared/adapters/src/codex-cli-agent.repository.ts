import { corj, isMissingPath, isSyntaxError } from '@puni-monorepo/shared-failures';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  PuniAgentAdapter,
  PuniAgentProfile,
  PuniAdapterRoundRequest,
  PuniAgentSpec,
  PuniAdapterRoundOutcome,
  PuniSecretUse,
  PuniSessionHandle,
} from '@puni-monorepo/shared-ports';
import {
  agentEnvironment,
  agentVariableNames,
  isRecord,
  roundPrompt,
  stopGroup,
  stopOnAbort,
  processAmbientNames,
  sessionVariables,
  isUnusableCommand,
} from './agent-processes.repository';
import { codexTelemetryOptions } from './agent-telemetry.repository';
import { agentLaunch } from './bubblewrap.repository';
import { codexConfinedMounts, codexHomeOf } from './codex-home.repository';
import { PuniProfileUnusable } from './failures';
import { commitNote, commitRound, isCommittedByPuni } from './codex-commit.repository';
import { runAwaited } from './bun-process-runner.repository';
import { accountOf } from './login-account.repository';
import { strictReplySchema, withoutStrictNulls } from './strict-schema';

export interface PuniCodexCliAgentSpec extends PuniAgentSpec {
  readonly command?: string | undefined;
}

const variableOfUse: ReadonlyMap<PuniSecretUse, string> = new Map([
  ['apiKey', 'CODEX_API_KEY'],
  ['subscriptionToken', 'CODEX_ACCESS_TOKEN'],
  ['bearerToken', 'CODEX_API_KEY'],
]);

function credentialVariables(
  profile: PuniAgentProfile,
  secret: string | undefined,
): Record<string, string> {
  const added: Record<string, string> = {};
  if (profile.credential.source === 'secret' && secret !== undefined) {
    added[variableOfUse.get(profile.credential.use) ?? 'CODEX_API_KEY'] = secret;
  }
  if (profile.endpoint.kind === 'gateway') added['OPENAI_BASE_URL'] = profile.endpoint.baseUrl;
  return added;
}

const statusTimeoutMs = 30_000;

function isThread(value: unknown): value is PuniSessionHandle {
  return typeof value === 'string' && value !== '';
}

function isAborted(signal: AbortSignal): boolean {
  return signal.aborted;
}

function erroredWith(text: string): PuniAdapterRoundOutcome {
  if (/401|unauthorized|not logged in|missing bearer/iu.test(text)) {
    return {
      kind: 'blocked',
      by: {
        kind: 'login',
        expected: 'a Codex login',
        found: undefined,
        how: 'sign in with codex login on this host, or give the profile an API key',
      },
    };
  }
  if (/usage limit|rate limit|429|quota/iu.test(text))
    return { kind: 'blocked', by: { kind: 'quota' } };
  if (/invalid_json_schema|response_format/iu.test(text)) {
    return { kind: 'unsupported', what: 'replySchema', reason: corj.scrubText(text.slice(0, 500)) };
  }
  return { kind: 'failed', reason: `codex: ${corj.scrubText(text.slice(0, 500))}` };
}

interface CodexRun {
  readonly thread: PuniSessionHandle | undefined;
  readonly message: string | undefined;
  readonly usage: Readonly<Record<string, unknown>> | undefined;
  readonly failure: string | undefined;
  readonly stderr: string;
  readonly code: number;
}

/** Only the ID token's `email` claim is read; the token is neither checked nor kept. */
function codexEmail(ambient: Readonly<Record<string, string>>): string | undefined {
  const home = codexHomeOf(ambient);
  if (home === undefined) return undefined;
  let auth: unknown;
  try {
    auth = JSON.parse(readFileSync(join(home, 'auth.json'), 'utf8'));
  } catch (cause) {
    // No login, or one written by a Codex whose auth.json this does not read: no email is known.
    if (isMissingPath(cause) || isSyntaxError(cause)) return undefined;
    throw cause;
  }
  const tokens = isRecord(auth) ? auth['tokens'] : undefined;
  const token = isRecord(tokens) ? tokens['id_token'] : undefined;
  const payload = typeof token === 'string' ? token.split('.')[1] : undefined;
  if (payload === undefined) return undefined;
  try {
    const claims: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return isRecord(claims) && typeof claims['email'] === 'string' ? claims['email'] : undefined;
  } catch (cause) {
    if (isSyntaxError(cause)) return undefined;
    throw cause;
  }
}

/** The sandbox is set by config, since `codex exec resume` takes no `-s`. */
export function createCodexCliAgent(): PuniAgentAdapter<PuniCodexCliAgentSpec> {
  const commandOf = (profile: PuniAgentProfile<PuniCodexCliAgentSpec>) =>
    profile.agent.command ?? 'codex';

  /** The prompt goes on standard input: Linux refuses an argument over 128 KiB. */
  async function run(
    round: PuniAdapterRoundRequest<PuniCodexCliAgentSpec>,
    argv: readonly string[],
    prompt: string,
    environment: Readonly<Record<string, string>>,
    signal: AbortSignal,
  ): Promise<CodexRun | 'missing'> {
    let child;
    try {
      child = Bun.spawn([...argv], {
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
    let thread: PuniSessionHandle | undefined;
    let message: string | undefined;
    let usage: Readonly<Record<string, unknown>> | undefined;
    let failure: string | undefined;
    const remembering: Promise<void>[] = [];
    const take = (line: string) => {
      let event: unknown;
      try {
        event = JSON.parse(line);
      } catch (cause) {
        // A line that is no JSON is the agent's own output, not an event.
        if (isSyntaxError(cause)) return;
        throw cause;
      }
      if (!isRecord(event)) return;
      const { type } = event;
      if (type === 'thread.started' && isThread(event['thread_id'])) {
        thread = event['thread_id'];
        remembering.push(round.rememberSession(thread));
      }
      const done = isRecord(event['item']) ? event['item'] : undefined;
      if (type === 'item.completed' && done !== undefined) {
        if (done['type'] === 'agent_message' && typeof done['text'] === 'string') {
          message = done['text'];
          round.reportProgress({ kind: 'text', text: done['text'] });
        } else if (typeof done['type'] === 'string') {
          round.reportProgress({ kind: 'tool', text: done['type'] });
        }
      }
      if (type === 'turn.completed' && isRecord(event['usage'])) usage = event['usage'];
      if (type === 'turn.failed' && isRecord(event['error'])) {
        const text = event['error']['message'];
        failure = typeof text === 'string' ? text : 'the turn failed';
      }
    };
    let buffered = '';
    const decoder = new TextDecoder();
    for await (const chunk of child.stdout) {
      buffered += decoder.decode(chunk, { stream: true });
      const lines = buffered.split('\n');
      buffered = lines.pop() ?? '';
      for (const line of lines) if (line.trim() !== '') take(line);
    }
    if (buffered.trim() !== '') take(buffered);
    const code = await child.exited;
    unwatch();
    await Promise.all(remembering);
    const stderr = await new Response(child.stderr).text();
    return { thread, message, usage, failure, stderr, code };
  }

  return {
    strategy: 'cli',
    agent: 'codex',
    continuation: 'reportedId',
    confines: true,
    readSpec(value) {
      if (!isRecord(value)) return { problem: 'its agent is not an object' };
      const { strategy, agent, command } = value;
      if (strategy !== 'cli' || agent !== 'codex') return { problem: 'its agent is not cli codex' };
      if (command !== undefined && (typeof command !== 'string' || command === '')) {
        return { problem: 'its codex command is not a command' };
      }
      return { value: { strategy, agent, ...(command === undefined ? {} : { command }) } };
    },
    readModel(value) {
      if (!isRecord(value) || typeof value['model'] !== 'string' || value['model'] === '') {
        return { problem: 'names no model for codex' };
      }
      const { effort } = value;
      if (effort !== undefined && (typeof effort !== 'string' || effort === '')) {
        return { problem: 'names an effort that is not a level, such as low or high' };
      }
      return { value: { model: value['model'], ...(effort === undefined ? {} : { effort }) } };
    },
    ambientNames: (profile) => processAmbientNames('codex', profile),
    readPermissions(tools) {
      if (tools.read === 'forbidden')
        return { problem: 'codex always reads its workspace, so read cannot be forbidden' };
      if (tools.edit !== tools.execute) {
        return {
          problem:
            'codex allows editing and running commands together or neither, so edit and execute must match',
        };
      }
      return { value: tools };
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
          kind: 'blocked',
          by: {
            kind: 'login',
            expected: 'a Codex login or API key',
            found: credential.cloud,
            how: 'codex takes no cloud identity; give the profile a host login or an API key',
          },
        };
      }
      const status = await runAwaited([commandOf(profile), 'login', 'status'], {
        env: agentEnvironment(ambient, { agentOwn: agentVariableNames('codex', profile) }),
        timeoutMs: statusTimeoutMs,
      });
      if (status === 'unstarted') {
        return { kind: 'blocked', by: { kind: 'agentCommand', command: commandOf(profile) } };
      }
      const said = `${status.stdout}${status.stderr}`.trim();
      if (status.code !== 0 || !/logged in/iu.test(said) || /not logged in/iu.test(said)) {
        return {
          kind: 'blocked',
          by: {
            kind: 'login',
            expected: 'a Codex login',
            found: undefined,
            how: 'sign in with codex login on this host',
          },
        };
      }
      return {
        kind: 'observed',
        login: /chatgpt/iu.test(said)
          ? { billing: 'subscription', method: 'chatgpt', ...accountOf(codexEmail(ambient)) }
          : { billing: 'metered', method: 'apiKey' },
      };
    },
    async performRound(round, signal) {
      if (signal.aborted) return { kind: 'cancelled' };
      const { profile } = round;
      const strict = strictReplySchema(round.replySchema);
      if ('problem' in strict)
        return { kind: 'unsupported', what: 'replySchema', reason: strict.problem };
      const secret = await round.credential();
      const environment = agentEnvironment(round.ambient, {
        agentOwn: agentVariableNames('codex', profile),
        workspace: round.workspace.environment,
        added: {
          ...sessionVariables(round.session),
          ...(round.telemetry.kind === 'on' ? { TRACEPARENT: round.telemetry.traceparent } : {}),
          ...credentialVariables(profile, secret),
        },
      });
      const scratch = mkdtempSync(join(tmpdir(), 'puni-codex-'));
      const schemaFile = join(scratch, 'schema.json');
      // eslint-disable-next-line puni/scrubbed-writes -- the reply schema the workflow wrote, which holds no failure text
      writeFileSync(schemaFile, JSON.stringify(strict.schema));
      // The schema lies under the host's temporary directory, which a confined round's private /tmp hides.
      const home = round.confine === undefined ? undefined : codexHomeOf(environment);
      if (round.confine !== undefined && home === undefined) {
        throw new PuniProfileUnusable({
          details: { reason: 'neither CODEX_HOME nor HOME is set, so no Codex home is known' },
        });
      }
      const mounts = home === undefined ? { kept: [], readable: [] } : codexConfinedMounts(home);
      const readable = [schemaFile, ...mounts.readable];
      const launch = agentLaunch(
        round,
        commandOf(profile),
        { ...mounts, readable },
        environment['PATH'],
        'own',
      );
      const { tools } = profile.permissions;
      // Codex reads the AGENTS.md of its working directory itself, so the prompt leaves it out.
      const options = [
        '--json',
        '--skip-git-repo-check',
        '--output-schema',
        schemaFile,
        '-m',
        profile.model.model,
        ...(profile.model.effort === undefined
          ? []
          : ['-c', `model_reasoning_effort="${profile.model.effort}"`]),
        '-c',
        `sandbox_mode="${tools.edit === 'allowed' ? 'workspace-write' : 'read-only'}"`,
        '-c',
        'approval_policy="never"',
        '-c',
        `sandbox_workspace_write.network_access=${tools.fetch === 'allowed' ? 'true' : 'false'}`,
        ...codexTelemetryOptions(round.telemetry),
      ];
      const promptOf = (asked: PuniAdapterRoundRequest<PuniCodexCliAgentSpec>) =>
        isCommittedByPuni(asked) ? `${roundPrompt(asked)}\n\n${commitNote}` : roundPrompt(asked);
      const prompt = promptOf(round);
      try {
        if ('blocked' in launch) return { kind: 'blocked', by: launch.blocked };
        let answered =
          round.conversation.kind === 'continuing'
            ? await run(
                round,
                launch.argvOf(['exec', 'resume', ...options, round.conversation.session, '-']),
                prompt,
                environment,
                signal,
              )
            : await run(
                round,
                launch.argvOf(['exec', ...options, '-']),
                prompt,
                environment,
                signal,
              );
        if (
          answered !== 'missing' &&
          answered.code !== 0 &&
          /no rollout found/iu.test(answered.stderr)
        ) {
          answered = await run(
            round,
            launch.argvOf(['exec', ...options, '-']),
            promptOf({ ...round, ask: { kind: 'task' } }),
            environment,
            signal,
          );
        }
        if (answered === 'missing')
          return { kind: 'blocked', by: { kind: 'agentCommand', command: commandOf(profile) } };
        if (isAborted(signal)) return { kind: 'cancelled' };
        const { message, usage, failure, stderr, code } = answered;
        if (failure !== undefined) return erroredWith(failure);
        if (message === undefined || code !== 0)
          return erroredWith(stderr.trim() || `codex exited ${String(code)}`);
        const receipt = {
          model: profile.model.model,
          login: { billing: 'unknown', method: 'codex' } as const,
          usage: {
            ...(typeof usage?.['input_tokens'] === 'number'
              ? { inputTokens: usage['input_tokens'] }
              : {}),
            ...(typeof usage?.['output_tokens'] === 'number'
              ? { outputTokens: usage['output_tokens'] }
              : {}),
          },
        };
        const uncommitted = isCommittedByPuni(round) ? await commitRound(round) : undefined;
        if (uncommitted !== undefined) {
          return {
            kind: 'failed',
            reason: `puni could not commit what codex changed: ${uncommitted}`,
            receipt,
          };
        }
        let reply: unknown;
        try {
          reply = JSON.parse(message);
        } catch (cause) {
          if (!isSyntaxError(cause)) throw cause;
          return { kind: 'unreadable', text: message, receipt };
        }
        return { kind: 'replied', reply: withoutStrictNulls(reply, round.replySchema), receipt };
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
    },
  };
}
