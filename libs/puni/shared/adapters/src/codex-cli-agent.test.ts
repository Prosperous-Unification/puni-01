import { afterEach, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import type {
  PuniAgentProfile,
  PuniAdapterRoundRequest,
  PuniConversationId,
  PuniExecutionKey,
  PuniSessionHandle,
} from '@puni-monorepo/shared-ports';
import { type PuniCodexCliAgentSpec, createCodexCliAgent } from './codex-cli-agent.repository';

const directories: string[] = [];

/** How often a 20 ms timer fired while `work` ran: near none when `work` held the event loop. */
async function ticksDuring(work: () => Promise<unknown>): Promise<number> {
  let ticks = 0;
  const timer = setInterval(() => {
    ticks += 1;
  }, 20);
  try {
    await work();
  } finally {
    clearInterval(timer);
  }
  return ticks;
}
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

/**
 * A stand-in `codex`: `login status` says what `login` gave it, half a second late once `slow` is
 * called; `exec` writes its arguments, its
 * prompt, the schema file it was given and its credential and telemetry variables beside it, writes `tea.txt` in its
 * working directory when `write` gave it one, then streams a thread, a
 * message and its usage, or the failure `fail` gave it, and exits with the code `exit` gave it;
 * once `stubborn` is called, it sleeps deaf to SIGTERM before it answers. `exec` also lists the
 * /tmp it sees.
 */
function fakeCodex() {
  const root = mkdtempSync(join(tmpdir(), 'puni-fake-codex-'));
  directories.push(root);
  const command = join(root, 'codex');
  writeFileSync(
    command,
    `#!/bin/sh
if [ "$1" = login ]; then if [ -f '${root}/slow' ]; then sleep 0.5; fi; cat '${root}/login' >&2; exit "$(cat '${root}/login-code')"; fi
printf '%s\\n' "$@" > '${root}/args'
cat > '${root}/prompt'
ls -A /tmp > '${root}/tmp-listing'
while [ "$#" -gt 0 ]; do if [ "$1" = --output-schema ]; then cp "$2" '${root}/schema'; fi; shift; done
env | grep -E '^(CODEX|OPENAI|PUNI_PUSH|OTEL_|TRACEPARENT=)' | sort > '${root}/env'
echo '{"type":"thread.started","thread_id":"0190aaaa-bbbb-7ccc-8ddd-eeeeffff0000"}'
echo '{"type":"turn.started"}'
if [ -f '${root}/stubborn' ]; then trap '' TERM; sleep 30; fi
if [ -f '${root}/fail' ]; then echo "{\\"type\\":\\"turn.failed\\",\\"error\\":{\\"message\\":\\"$(cat '${root}/fail')\\"}}"; exit 1; fi
if [ -f '${root}/write' ]; then cp '${root}/write' tea.txt; fi
if [ -n "$CODEX_HOME" ]; then echo saved > "$CODEX_HOME/session.jsonl"; { echo changed >> "$CODEX_HOME/config.toml"; } 2>/dev/null || touch '${root}/config-refused'; { echo '{}' > "$CODEX_HOME/hooks.json"; } 2>/dev/null || touch '${root}/hooks-refused'; fi
echo '{"type":"item.completed","item":{"type":"command_execution"}}'
echo "{\\"type\\":\\"item.completed\\",\\"item\\":{\\"type\\":\\"agent_message\\",\\"text\\":$(cat '${root}/message')}}"
echo '{"type":"turn.completed","usage":{"input_tokens":100,"output_tokens":7}}'
if [ -f '${root}/exit' ]; then exit "$(cat '${root}/exit')"; fi
`,
  );
  chmodSync(command, 0o755);
  return {
    command,
    say: (text: string) => {
      writeFileSync(join(root, 'message'), JSON.stringify(text));
    },
    write: (text: string) => {
      writeFileSync(join(root, 'write'), text);
    },
    fail: (text: string) => {
      writeFileSync(join(root, 'fail'), text);
    },
    slow: () => {
      writeFileSync(join(root, 'slow'), '');
    },
    stubborn: () => {
      writeFileSync(join(root, 'stubborn'), '');
    },
    exit: (code: number) => {
      writeFileSync(join(root, 'exit'), String(code));
    },
    login: (text: string, code: number) => {
      writeFileSync(join(root, 'login'), text);
      writeFileSync(join(root, 'login-code'), String(code));
    },
    prompt: () => readFileSync(join(root, 'prompt'), 'utf8'),
    args: () => readFileSync(join(root, 'args'), 'utf8').split('\n').slice(0, -1),
    schema: (): unknown => JSON.parse(readFileSync(join(root, 'schema'), 'utf8')),
    env: () => readFileSync(join(root, 'env'), 'utf8'),
    tmpListing: () => readFileSync(join(root, 'tmp-listing'), 'utf8').split('\n'),
  };
}

const profileOf = (
  command: string,
  tools: { edit: string; execute: string } = { edit: 'allowed', execute: 'allowed' },
) =>
  ({
    name: 'coder',
    agent: { strategy: 'cli', agent: 'codex', command },
    model: { model: 'gpt-x', effort: 'low' },
    credential: { source: 'hostLogin' },
    endpoint: { kind: 'vendor' },
    permissions: {
      subscriptionLogin: 'allowed',
      push: 'allowed',
      pullRequest: 'allowed',
      tools: { read: 'allowed', ...tools, fetch: 'forbidden' },
    },
    limits: { refusals: 3, roundTimeoutMs: 60_000 },
  }) as unknown as PuniAgentProfile<PuniCodexCliAgentSpec>;

const schema = {
  type: 'object',
  properties: { tea: { type: 'string' }, note: { type: 'string' } },
  required: ['tea'],
  additionalProperties: false,
};

function roundOf(
  profile: PuniAgentProfile<PuniCodexCliAgentSpec>,
  overrides: Partial<PuniAdapterRoundRequest<PuniCodexCliAgentSpec>> = {},
) {
  const sessions: PuniSessionHandle[] = [];
  const round: PuniAdapterRoundRequest<PuniCodexCliAgentSpec> = {
    profile,
    session: {},
    telemetry: { kind: 'off' },
    executionKey: 'k' as PuniExecutionKey,
    conversation: { kind: 'opening', id: 'c' as PuniConversationId },
    ask: { kind: 'task' },
    task: 'brew',
    instructions: 'Name a tea.',
    input: {},
    replySchema: schema,
    workspace: { kind: 'workspace', directory: tmpdir(), environment: { PUNI_PUSH: 'allowed' } },
    ambient: { PATH: process.env['PATH'] ?? '', OPENAI_API_KEY: 'from-the-host' },
    credential: () => Promise.resolve(undefined),
    reportProgress: () => undefined,
    rememberSession: (session) => {
      sessions.push(session);
      return Promise.resolve();
    },
    rememberProcess: () => Promise.resolve(),
    ...overrides,
  };
  return { round, sessions };
}

/** A git repository with one commit, standing in for a run's worktree. */
function worktree(): string {
  const directory = mkdtempSync(join(tmpdir(), 'puni-codex-worktree-'));
  directories.push(directory);
  for (const args of [
    ['init', '--quiet'],
    ['config', 'user.name', 'Puni Test'],
    ['config', 'user.email', 'puni@example.test'],
    ['commit', '--quiet', '--allow-empty', '-m', 'start'],
  ]) {
    Bun.spawnSync(['git', '-C', directory, ...args]);
  }
  return directory;
}

const gitOut = (directory: string, ...args: string[]) =>
  Bun.spawnSync(['git', '-C', directory, ...args])
    .stdout.toString()
    .trim();

describe('[p20] the Codex CLI agent', () => {
  test('in a worktree of puni, has what it changed committed by puni, and is told so', async () => {
    const codex = fakeCodex();
    codex.say('{"tea":"Sencha"}');
    codex.write('sencha\n');
    const directory = worktree();
    const { round } = roundOf(profileOf(codex.command), {
      workspace: { kind: 'worktree', directory, environment: { PUNI_PUSH: 'allowed' } },
    });

    const outcome = await createCodexCliAgent().performRound(round, new AbortController().signal);

    expect(outcome).toMatchObject({ kind: 'replied', reply: { tea: 'Sencha' } });
    expect(gitOut(directory, 'log', '-1', '--format=%s')).toBe('brew: what codex changed (gpt-x)');
    expect(gitOut(directory, 'show', 'HEAD:tea.txt')).toBe('sencha');
    expect(gitOut(directory, 'status', '--porcelain')).toBe('');
    expect(codex.prompt()).toContain('so do not commit');
  });

  test('fails, committing nothing, when codex exits unsuccessfully after a reply', async () => {
    const codex = fakeCodex();
    codex.say('{"tea":"Sencha"}');
    codex.write('sencha\n');
    codex.exit(3);
    const directory = worktree();
    const { round } = roundOf(profileOf(codex.command), {
      workspace: { kind: 'worktree', directory, environment: { PUNI_PUSH: 'allowed' } },
    });

    const outcome = await createCodexCliAgent().performRound(round, new AbortController().signal);

    expect(outcome).toMatchObject({ kind: 'failed', reason: 'codex: codex exited 3' });
    expect(gitOut(directory, 'log', '--format=%s')).toBe('start');
  });

  test("commits with the agent's environment, so hooks see no other host variable", async () => {
    const codex = fakeCodex();
    codex.say('{"tea":"Sencha"}');
    codex.write('sencha\n');
    const directory = worktree();
    const seen = join(directory, '..', `${directory.split('/').at(-1) ?? ''}.env`);
    directories.push(seen);
    const hook = join(directory, '.git', 'hooks', 'pre-commit');
    writeFileSync(hook, `#!/bin/sh\nenv > '${seen}'\n`);
    chmodSync(hook, 0o755);
    const { round } = roundOf(profileOf(codex.command), {
      workspace: { kind: 'worktree', directory, environment: { PUNI_PUSH: 'allowed' } },
      ambient: {
        PATH: process.env['PATH'] ?? '',
        HOME: process.env['HOME'] ?? '',
        SECRET_LEAK: 'host-only',
        GIT_DIR: join(directory, 'elsewhere'),
      },
    });

    const outcome = await createCodexCliAgent().performRound(round, new AbortController().signal);

    expect(outcome).toMatchObject({ kind: 'replied' });
    expect(gitOut(directory, 'show', 'HEAD:tea.txt')).toBe('sencha');
    expect(readFileSync(seen, 'utf8')).not.toContain('SECRET_LEAK');
  });

  test('a stop that comes while puni keeps the pid kills an agent that ignores SIGTERM', async () => {
    const codex = fakeCodex();
    codex.stubborn();
    const controller = new AbortController();
    const { round } = roundOf(profileOf(codex.command), {
      rememberProcess: () => {
        controller.abort();
        return Promise.resolve();
      },
    });
    const started = Date.now();

    expect(await createCodexCliAgent().performRound(round, controller.signal)).toEqual({
      kind: 'cancelled',
    });
    expect(Date.now() - started).toBeLessThan(5000);
  }, 15_000);

  test('observes a slow login, and commits through a slow hook, without holding the event loop', async () => {
    const codex = fakeCodex();
    codex.login('Logged in using ChatGPT', 0);
    codex.slow();
    const observe = () =>
      createCodexCliAgent().observeLogin(profileOf(codex.command), {
        PATH: process.env['PATH'] ?? '',
      });
    codex.say('{"tea":"Sencha"}');
    codex.write('sencha\n');
    const directory = worktree();
    const hook = join(directory, '.git', 'hooks', 'pre-commit');
    writeFileSync(hook, '#!/bin/sh\nsleep 0.5\n');
    chmodSync(hook, 0o755);
    const { round } = roundOf(profileOf(codex.command), {
      workspace: { kind: 'worktree', directory, environment: { PUNI_PUSH: 'allowed' } },
    });
    const perform = () => createCodexCliAgent().performRound(round, new AbortController().signal);

    expect(await ticksDuring(observe)).toBeGreaterThan(10);
    expect(await ticksDuring(perform)).toBeGreaterThan(10);
    expect(gitOut(directory, 'show', 'HEAD:tea.txt')).toBe('sencha');
  });

  test("in a worktree whose hooks refuse puni's commit, fails naming why", async () => {
    const codex = fakeCodex();
    codex.say('{"tea":"Sencha"}');
    codex.write('sencha\n');
    const directory = worktree();
    const hook = join(directory, '.git', 'hooks', 'pre-commit');
    writeFileSync(hook, '#!/bin/sh\necho "the gate refuses tea.txt" >&2\nexit 1\n');
    chmodSync(hook, 0o755);
    const { round } = roundOf(profileOf(codex.command), {
      workspace: { kind: 'worktree', directory, environment: { PUNI_PUSH: 'allowed' } },
    });

    const outcome = await createCodexCliAgent().performRound(round, new AbortController().signal);

    expect(outcome).toMatchObject({
      kind: 'failed',
      reason: 'puni could not commit what codex changed: the gate refuses tea.txt',
    });
  });

  test('in the workspace, or unable to edit, commits nothing and is not told to leave it', async () => {
    const codex = fakeCodex();
    codex.say('{"tea":"Sencha"}');
    const directory = worktree();
    const { round } = roundOf(
      profileOf(codex.command, { edit: 'forbidden', execute: 'forbidden' }),
      { workspace: { kind: 'worktree', directory, environment: {} } },
    );

    await createCodexCliAgent().performRound(round, new AbortController().signal);

    expect(gitOut(directory, 'log', '--format=%s')).toBe('start');
    expect(codex.prompt()).not.toContain('so do not commit');

    codex.write('sencha\n');
    const { round: inWorkspace } = roundOf(profileOf(codex.command), {
      workspace: { kind: 'workspace', directory, environment: {} },
    });
    await createCodexCliAgent().performRound(inWorkspace, new AbortController().signal);

    expect(gitOut(directory, 'log', '--format=%s')).toBe('start');
    expect(gitOut(directory, 'status', '--porcelain')).toBe('?? tea.txt');
    expect(codex.prompt()).not.toContain('so do not commit');
  });

  test("tells Codex its round's run in its telemetry's resource attributes", async () => {
    const codex = fakeCodex();
    codex.say('{"tea":"Gyokuro","note":null}');
    const { round } = roundOf(profileOf(codex.command), {
      session: { 'puni.run.id': 'run-1', 'puni.task.name': 'brew' },
    });

    await createCodexCliAgent().performRound(round, new AbortController().signal);

    expect(codex.env()).toBe(
      'OTEL_RESOURCE_ATTRIBUTES=puni.run.id=run-1,puni.task.name=brew\nPUNI_PUSH=allowed\n',
    );
  });

  test("sends Codex's logs, traces and metrics, prompts and replies included, to the round's collector", async () => {
    const codex = fakeCodex();
    codex.say('{"tea":"Gyokuro","note":null}');
    const { round } = roundOf(profileOf(codex.command), {
      telemetry: { kind: 'on', endpoint: 'http://127.0.0.1:4318', traceparent: 'tp-1' },
    });

    await createCodexCliAgent().performRound(round, new AbortController().signal);

    const exporter = (path: string) =>
      `{ otlp-http = { endpoint = "http://127.0.0.1:4318/v1/${path}", protocol = "binary" } }`;
    expect(codex.args().join(' ')).toContain(
      [
        `-c otel.exporter=${exporter('logs')}`,
        `-c otel.trace_exporter=${exporter('traces')}`,
        `-c otel.metrics_exporter=${exporter('metrics')}`,
        '-c otel.log_user_prompt=true',
        '-c otel.log_agent_responses=true',
        '-c otel.tool_result.max_bytes=1048576',
      ].join(' '),
    );
    expect(codex.env()).toBe('PUNI_PUSH=allowed\nTRACEPARENT=tp-1\n');
  });

  test('a round whose telemetry is off gives Codex no telemetry setting', async () => {
    const codex = fakeCodex();
    codex.say('{"tea":"Gyokuro","note":null}');
    const { round } = roundOf(profileOf(codex.command));

    await createCodexCliAgent().performRound(round, new AbortController().signal);

    expect(codex.args().filter((arg) => arg.startsWith('otel.'))).toEqual([]);
    expect(codex.env()).toBe('PUNI_PUSH=allowed\n');
  });

  test('takes a prompt longer than Linux lets one argument be', async () => {
    const codex = fakeCodex();
    codex.say('{"tea":"Sencha"}');
    const { round } = roundOf(profileOf(codex.command), {
      input: { topic: 'x'.repeat(200_000) },
    });

    const outcome = await createCodexCliAgent().performRound(round, new AbortController().signal);

    expect(outcome).toMatchObject({ kind: 'replied', reply: { tea: 'Sencha' } });
    expect(codex.prompt()).toContain('x'.repeat(200_000));
  });

  test('a confined Codex round opens its reply schema under a private /tmp, and keeps its state but not its configuration', async () => {
    const codex = fakeCodex();
    codex.say(JSON.stringify({ tea: 'sencha', note: 'hot' }));
    const scratch = dirname(codex.command);
    const hostTemporary = mkdtempSync('/tmp/puni-host-');
    directories.push(hostTemporary);
    // Outside /tmp, which the confined round's private /tmp would hide.
    const here = realpathSync(import.meta.dir);
    const parent = here.startsWith('/tmp/') ? realpathSync(homedir()) : here;
    const home = mkdtempSync(join(parent, 'puni-codex-home-'));
    directories.push(home);
    writeFileSync(join(home, 'config.toml'), 'model = "kept"\n');
    const { round } = roundOf(profileOf(codex.command), {
      confine: 'toWorkspace',
      workspace: { kind: 'workspace', directory: scratch, environment: {} },
      ambient: { PATH: process.env['PATH'] ?? '', CODEX_HOME: home },
    });

    const outcome = await createCodexCliAgent().performRound(round, new AbortController().signal);

    expect(outcome).toMatchObject({ kind: 'replied', reply: { tea: 'sencha', note: 'hot' } });
    expect(codex.schema()).toMatchObject({ required: ['tea', 'note'] });
    const args = codex.args();
    expect(args[args.indexOf('--output-schema') + 1]).toStartWith(tmpdir());
    expect(codex.tmpListing()).not.toContain(basename(hostTemporary));
    expect(readFileSync(join(home, 'session.jsonl'), 'utf8')).toBe('saved\n');
    expect(readFileSync(join(home, 'config.toml'), 'utf8')).toBe('model = "kept"\n');
    expect(existsSync(join(scratch, 'config-refused'))).toBe(true);
    // A home without hooks still keeps a confined session from creating them.
    expect(readFileSync(join(home, 'hooks.json'), 'utf8')).toBe('');
    expect(existsSync(join(scratch, 'hooks-refused'))).toBe(true);
  });

  test('keeps the thread Codex names, holds the reply to a strict schema, and relaxes it back', async () => {
    const codex = fakeCodex();
    codex.say('{"tea":"Gyokuro","note":null}');
    const { round, sessions } = roundOf(profileOf(codex.command));

    const outcome = await createCodexCliAgent().performRound(round, new AbortController().signal);

    expect(outcome).toEqual({
      kind: 'replied',
      reply: { tea: 'Gyokuro' },
      receipt: {
        model: 'gpt-x',
        login: { billing: 'unknown', method: 'codex' },
        usage: { inputTokens: 100, outputTokens: 7 },
      },
    });
    expect(sessions.map(String)).toEqual(['0190aaaa-bbbb-7ccc-8ddd-eeeeffff0000']);
    expect(codex.schema()).toEqual({
      type: 'object',
      properties: {
        tea: { type: 'string' },
        note: { type: ['string', 'null'] },
      },
      required: ['tea', 'note'],
      additionalProperties: false,
    });
    const args = codex.args();
    expect(args.slice(0, 2)).toEqual(['exec', '--json']);
    expect(args).toContain('sandbox_mode="workspace-write"');
    expect(args.some((arg) => arg.startsWith('sandbox_workspace_write.writable_roots'))).toBe(
      false,
    );
    expect(args).toContain('approval_policy="never"');
    expect(args[args.indexOf('--disable') + 1]).toBe('hooks');
    expect(args).toContain('model_reasoning_effort="low"');
    expect(codex.env()).toBe('PUNI_PUSH=allowed\n');
  });

  test('answers unsupported for a reply schema open to other properties, before running codex', async () => {
    const codex = fakeCodex();
    const { round } = roundOf(profileOf(codex.command), {
      replySchema: { type: 'object', properties: { kind: { type: 'string' } }, required: ['kind'] },
    });

    expect(await createCodexCliAgent().performRound(round, new AbortController().signal)).toEqual({
      kind: 'unsupported',
      what: 'replySchema',
      reason:
        'the reply schema is an object open to other properties (it does not say additionalProperties: false), which a strict schema cannot hold',
    });
  });

  test('resumes the thread with the refusal; a failed login blocks the round', async () => {
    const codex = fakeCodex();
    codex.say('{"tea":"Sencha"}');
    const { round } = roundOf(profileOf(codex.command), {
      conversation: {
        kind: 'continuing',
        id: 'c' as PuniConversationId,
        session: 't-1' as PuniSessionHandle,
      },
      ask: { kind: 'refusal', reason: 'not green' },
    });

    await createCodexCliAgent().performRound(round, new AbortController().signal);
    const args = codex.args();
    const prompt = codex.prompt();
    codex.fail('unexpected status 401 Unauthorized: Missing bearer');
    const failed = await createCodexCliAgent().performRound(
      roundOf(profileOf(codex.command)).round,
      new AbortController().signal,
    );

    expect(args.slice(0, 2)).toEqual(['exec', 'resume']);
    expect(args).not.toContain('-s');
    expect(args).toContain('sandbox_mode="workspace-write"');
    expect(args).toContain('t-1');
    expect(prompt).toContain('Your reply was refused: not green');
    expect(failed).toMatchObject({ kind: 'blocked', by: { kind: 'login' } });
  });

  test('names the account of a ChatGPT login by the hash of the address its auth file holds', async () => {
    const codex = fakeCodex();
    const home = mkdtempSync(join(tmpdir(), 'puni-codex-home-'));
    const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const token = `${part({ alg: 'none' })}.${part({ email: 'Ann@Example.com' })}.signature`;
    writeFileSync(join(home, 'auth.json'), JSON.stringify({ tokens: { id_token: token } }));
    codex.login('Logged in using ChatGPT', 0);

    const observed = await createCodexCliAgent().observeLogin(profileOf(codex.command), {
      PATH: process.env['PATH'] ?? '',
      CODEX_HOME: home,
    });

    const hash = new Bun.CryptoHasher('sha256').update('ann@example.com').digest('hex');
    expect(observed).toEqual({
      kind: 'observed',
      login: { billing: 'subscription', method: 'chatgpt', account: `sha256:${hash.slice(0, 16)}` },
    });
    rmSync(home, { recursive: true, force: true });
  });

  test('reads its login from codex login status, and refuses tools it cannot keep apart', async () => {
    const codex = fakeCodex();
    const agent = createCodexCliAgent();

    codex.login('Logged in using ChatGPT', 0);
    const chatgpt = await agent.observeLogin(profileOf(codex.command), {
      PATH: process.env['PATH'] ?? '',
    });
    codex.login('Not logged in', 1);
    const none = await agent.observeLogin(profileOf(codex.command), {
      PATH: process.env['PATH'] ?? '',
    });

    expect(chatgpt).toEqual({
      kind: 'observed',
      login: { billing: 'subscription', method: 'chatgpt' },
    });
    expect(none).toMatchObject({ kind: 'blocked', by: { kind: 'login' } });
    expect(
      agent.readPermissions({
        read: 'allowed',
        edit: 'allowed',
        execute: 'forbidden',
        fetch: 'forbidden',
      }),
    ).toEqual({
      problem:
        'codex allows editing and running commands together or neither, so edit and execute must match',
    });
  });
});

describe('[p20] an agent command that cannot run', () => {
  test('a command that is there but not executable blocks the round naming it, as a missing one does', async () => {
    const { command } = fakeCodex();
    chmodSync(command, 0o644);
    const { round } = roundOf(profileOf(command));

    expect(await createCodexCliAgent().performRound(round, new AbortController().signal)).toEqual({
      kind: 'blocked',
      by: { kind: 'agentCommand', command },
    });
  });
});

describe('[p10] the Codex CLI agent redacts', () => {
  test('a failure that quotes a credential is a reason with the credential redacted', async () => {
    const token = `${['gh', 'p_'].join('')}${'a1B2'.repeat(9)}`;
    const codex = fakeCodex();
    codex.fail(`refused ${token}`);
    const { round } = roundOf(profileOf(codex.command));

    const outcome = await createCodexCliAgent().performRound(round, new AbortController().signal);

    expect(JSON.stringify(outcome)).not.toContain(token);
    expect(outcome).toMatchObject({ kind: 'failed', reason: 'codex: refused [redacted]' });
  });
});
