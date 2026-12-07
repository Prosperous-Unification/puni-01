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
  agentVariables,
  isRecord,
  roundPrompt,
  stopGroup,
  stopOnAbort,
  processAmbientNames,
  sessionVariables,
} from './agent-processes.repository';
import { codexTelemetryOptions } from './agent-telemetry.repository';
import { runAwaited } from './bun-process-runner.repository';
import { accountOf } from './login-account.repository';
import { strictReplySchema, withoutStrictNulls } from './strict-schema';

/** A profile's agent on the Codex CLI: `command`, `codex` on the `PATH` unless named. */
export interface PuniCodexCliAgentSpec extends PuniAgentSpec {
  readonly command?: string | undefined;
}

/** The variable Codex reads a secret from, by how the secret is used. */
const variableOfUse: ReadonlyMap<PuniSecretUse, string> = new Map([
  ['apiKey', 'CODEX_API_KEY'],
  ['subscriptionToken', 'CODEX_ACCESS_TOKEN'],
  ['bearerToken', 'CODEX_API_KEY'],
]);

/** The variables a round's credential and endpoint add, `secret` its resolved value. */
function credentialEnvironment(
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

/** How long `codex login status` may take before it is killed. */
const statusTimeoutMs = 30_000;

/** How long each git call of puni's commit, its hooks with it, may take before it is killed. */
const commitTimeoutMs = 30 * 60 * 1000;

/** Whether `value` names a thread: a string that is not empty. */
function isThread(value: unknown): value is PuniSessionHandle {
  return typeof value === 'string' && value !== '';
}

/** Whether `signal` has stopped the round, read when asked. */
function stopped(signal: AbortSignal): boolean {
  return signal.aborted;
}

/** The impediment or failure a Codex error `text` is. */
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
    return { kind: 'unsupported', what: 'replySchema', reason: text.slice(0, 500) };
  }
  return { kind: 'failed', reason: `codex: ${text.slice(0, 500)}` };
}

/** What one `codex exec` run answered: its thread, last message, usage, failure, stderr and code. */
interface CodexRun {
  readonly thread: PuniSessionHandle | undefined;
  readonly message: string | undefined;
  readonly usage: Readonly<Record<string, unknown>> | undefined;
  readonly failure: string | undefined;
  readonly stderr: string;
  readonly code: number;
}

/** Whether puni commits what a Codex `round` changes: in a worktree of puni's, when it may edit. */
function committedByPuni(round: PuniAdapterRoundRequest<PuniCodexCliAgentSpec>): boolean {
  return round.workspace.kind === 'worktree' && round.profile.permissions.tools.edit === 'allowed';
}

/** What Codex is told when puni commits for it, so it leaves its changes for puni. */
const commitNote =
  "Your sandbox cannot write git's data, so do not commit: leave your changes in the working tree, and puni commits them on this branch when your turn ends. Pushing and opening pull requests are not possible from your sandbox.";

/**
 * Commits every change a Codex round left in its worktree, as {@link committedByPuni} says, with
 * the run's hooks and the agent's own environment (see {@link agentEnvironment}) less its
 * credential, so the repository's own hooks judge the commit as they would the agent's and see no
 * other host variable; answers why it could not, or `undefined` when it did or had nothing to
 * commit. Codex cannot commit itself: its sandbox keeps the git directory a worktree's `.git` file
 * names read-only, however writable the worktree is.
 */
async function commitRound(
  round: PuniAdapterRoundRequest<PuniCodexCliAgentSpec>,
): Promise<string | undefined> {
  const git = async (args: readonly string[]) => {
    const run = await runAwaited(['git', '-C', round.workspace.directory, ...args], {
      env: agentEnvironment(
        round.ambient,
        agentVariables('codex', round.profile),
        round.workspace.environment,
        { GIT_TERMINAL_PROMPT: '0' },
      ),
      timeoutMs: commitTimeoutMs,
    });
    if (run === 'unstarted') return { code: -1, said: 'git could not be started' };
    return { code: run.code, said: `${run.stderr}${run.stdout}`.trim() };
  };
  const status = await git(['status', '--porcelain']);
  if (status.code !== 0) return `git status failed: ${status.said.slice(0, 500)}`;
  if (status.said === '') return undefined;
  const added = await git(['add', '--all']);
  if (added.code !== 0) return `git add failed: ${added.said.slice(0, 500)}`;
  const message = `${round.task}: what codex changed (${round.profile.model.model})`;
  const committed = await git(['commit', '--quiet', '-m', message]);
  if (committed.code !== 0)
    return committed.said.slice(0, 1000) || `git commit exited ${String(committed.code)}`;
  return undefined;
}

/**
 * The address of the ChatGPT account Codex is logged in with: the `email` claim of the ID token in
 * `auth.json` of its home, `CODEX_HOME` or else `.codex` in `HOME`, both as `ambient` names them.
 * Only that claim is read; the token is not checked or kept. `undefined` where there is no such
 * file or claim, as on a host that logs in another way.
 */
function codexEmail(ambient: Readonly<Record<string, string>>): string | undefined {
  const home =
    ambient['CODEX_HOME'] ??
    (ambient['HOME'] === undefined ? undefined : join(ambient['HOME'], '.codex'));
  if (home === undefined) return undefined;
  let auth: unknown;
  try {
    auth = JSON.parse(readFileSync(join(home, 'auth.json'), 'utf8'));
  } catch {
    return undefined;
  }
  const tokens = isRecord(auth) ? auth['tokens'] : undefined;
  const token = isRecord(tokens) ? tokens['id_token'] : undefined;
  const payload = typeof token === 'string' ? token.split('.')[1] : undefined;
  if (payload === undefined) return undefined;
  try {
    const claims: unknown = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return isRecord(claims) && typeof claims['email'] === 'string' ? claims['email'] : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The {@link PuniAgentAdapter} of Codex driven headless through the host's `codex exec --json`. Codex
 * names each conversation's thread itself, kept the moment it starts, and `codex exec resume`
 * continues it. The reply is held to a strict form of the task's schema with `--output-schema`,
 * as Codex accepts strict schemas only. Its sandbox lets a round edit and run commands in the
 * workspace together or neither (`workspace-write` or `read-only`, set by config, since `codex exec
 * resume` takes no `-s`), with network only when the
 * profile allows fetching, and approvals never asked. Codex cannot commit, so puni commits what a
 * round that replied changed in a worktree of its own (see {@link commitRound}); a commit its
 * hooks refuse fails the round. The environment comes from an allow-list, so
 * the profile's credential is the one used.
 */
export function createCodexCliAgent(): PuniAgentAdapter<PuniCodexCliAgentSpec> {
  const commandOf = (profile: PuniAgentProfile<PuniCodexCliAgentSpec>) =>
    profile.agent.command ?? 'codex';

  /**
   * Runs `codex` with `args`, streaming its events to `round` until it ends or `signal` aborts. The
   * prompt goes in on standard input, as Linux refuses an argument over 128 KiB.
   */
  async function run(
    round: PuniAdapterRoundRequest<PuniCodexCliAgentSpec>,
    args: readonly string[],
    prompt: string,
    environment: Readonly<Record<string, string>>,
    signal: AbortSignal,
  ): Promise<CodexRun | 'missing'> {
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
    } catch {
      return 'missing';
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
      } catch {
        return;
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
        env: agentEnvironment(ambient, agentVariables('codex', profile), {}, {}),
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
      const environment = agentEnvironment(
        round.ambient,
        agentVariables('codex', profile),
        round.workspace.environment,
        {
          ...sessionVariables(round.session),
          ...(round.telemetry.kind === 'on' ? { TRACEPARENT: round.telemetry.traceparent } : {}),
          ...credentialEnvironment(profile, secret),
        },
      );
      const scratch = mkdtempSync(join(tmpdir(), 'puni-codex-'));
      const schemaFile = join(scratch, 'schema.json');
      writeFileSync(schemaFile, JSON.stringify(strict.schema));
      const { tools } = profile.permissions;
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
        committedByPuni(asked) ? `${roundPrompt(asked)}\n\n${commitNote}` : roundPrompt(asked);
      const prompt = promptOf(round);
      try {
        let answered =
          round.conversation.kind === 'continuing'
            ? await run(
                round,
                ['exec', 'resume', ...options, round.conversation.session, '-'],
                prompt,
                environment,
                signal,
              )
            : await run(round, ['exec', ...options, '-'], prompt, environment, signal);
        if (
          answered !== 'missing' &&
          answered.code !== 0 &&
          /no rollout found/iu.test(answered.stderr)
        ) {
          answered = await run(
            round,
            ['exec', ...options, '-'],
            promptOf({ ...round, ask: { kind: 'task' } }),
            environment,
            signal,
          );
        }
        if (answered === 'missing')
          return { kind: 'blocked', by: { kind: 'agentCommand', command: commandOf(profile) } };
        if (stopped(signal)) return { kind: 'cancelled' };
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
        const uncommitted = committedByPuni(round) ? await commitRound(round) : undefined;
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
        } catch {
          return { kind: 'unreadable', text: message, receipt };
        }
        return { kind: 'replied', reply: withoutStrictNulls(reply, round.replySchema), receipt };
      } finally {
        rmSync(scratch, { recursive: true, force: true });
      }
    },
  };
}
