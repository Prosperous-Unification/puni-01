import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import type {
  PuniAgentProfile,
  PuniAdapterRoundRequest,
  PuniConversationId,
  PuniExecutionKey,
  PuniSessionHandle,
} from '@puni-monorepo/shared-ports';
import {
  type PuniClaudeCliAgentSpec,
  claudeSessionOf,
  createClaudeCliAgent,
} from './claude-cli-agent.repository';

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
 * A stand-in `claude`: `auth status --json` answers what `authenticate` gave it, half a second
 * late once `slow` is called; a turn writes its
 * arguments, its prompt, its environment's credential and telemetry variables to files beside it, streams a
 * text, then answers what `answer` gave it, or sleeps when that is `sleep`, or sleeps deaf to
 * SIGTERM when it is `stubborn`. A turn also lists the /tmp it sees.
 */
function fakeClaude() {
  const root = mkdtempSync(join(tmpdir(), 'puni-fake-claude-'));
  directories.push(root);
  const command = join(root, 'claude');
  writeFileSync(
    command,
    `#!/bin/sh
if [ "$1" = auth ]; then if [ -f '${root}/slow' ]; then sleep 0.5; fi; cat '${root}/auth'; exit 0; fi
printf '%s\\n' "$@" > '${root}/args'
if [ -n "$CLAUDE_CONFIG_DIR" ]; then echo saved > "$CLAUDE_CONFIG_DIR/projects/session.jsonl"; fi
cat > '${root}/prompt'
ls -A /tmp > '${root}/tmp-listing'
env | grep -E '^(ANTHROPIC|CLAUDE_CODE|PUNI_PUSH|SECRET_LEAK)' | grep -v '^ANTHROPIC_CUSTOM_HEADERS=' | sort > '${root}/env'
printf '%s' "$ANTHROPIC_CUSTOM_HEADERS" > '${root}/headers'
printf '%s' "$OTEL_RESOURCE_ATTRIBUTES" > '${root}/attributes'
env | grep -E '^(OTEL_|TRACEPARENT=|CLAUDE_CODE_(ENABLE|ENHANCED)_TELEMETRY)' | grep -v '^OTEL_RESOURCE_ATTRIBUTES=' | sort > '${root}/telemetry'
echo '{"type":"system","subtype":"init"}'
echo '{"type":"assistant","message":{"content":[{"type":"text","text":"brewing"},{"type":"tool_use","name":"Read"}]}}'
if [ "$(cat '${root}/result')" = sleep ]; then exec sleep 30; fi
if [ "$(cat '${root}/result')" = stubborn ]; then trap '' TERM; sleep 30; fi
cat '${root}/result'
`,
  );
  chmodSync(command, 0o755);
  return {
    command,
    answer: (ending: string) => {
      writeFileSync(join(root, 'result'), `${ending}\n`);
    },
    slow: () => {
      writeFileSync(join(root, 'slow'), '');
    },
    authenticate: (auth: string) => {
      writeFileSync(join(root, 'auth'), `${auth}\n`);
    },
    prompt: () => readFileSync(join(root, 'prompt'), 'utf8'),
    args: () => readFileSync(join(root, 'args'), 'utf8').split('\n').slice(0, -1),
    env: () => readFileSync(join(root, 'env'), 'utf8'),
    headers: () => readFileSync(join(root, 'headers'), 'utf8'),
    attributes: () => readFileSync(join(root, 'attributes'), 'utf8'),
    telemetry: () => readFileSync(join(root, 'telemetry'), 'utf8'),
    tmpListing: () => readFileSync(join(root, 'tmp-listing'), 'utf8').split('\n'),
  };
}

const profileOf = (
  command: string,
  credential: PuniAgentProfile['credential'] = { source: 'hostLogin' },
) =>
  ({
    name: 'writer',
    agent: { strategy: 'cli', agent: 'claude', command },
    model: { model: 'haiku', effort: 'low' },
    credential,
    endpoint: { kind: 'vendor' },
    permissions: {
      subscriptionLogin: 'allowed',
      push: 'forbidden',
      pullRequest: 'allowed',
      tools: { read: 'allowed', edit: 'allowed', execute: 'forbidden', fetch: 'forbidden' },
    },
    limits: { refusals: 3, roundTimeoutMs: 60_000 },
  }) as unknown as PuniAgentProfile<PuniClaudeCliAgentSpec>;

function roundOf(
  profile: PuniAgentProfile<PuniClaudeCliAgentSpec>,
  ambient: Readonly<Record<string, string>>,
  overrides: Partial<PuniAdapterRoundRequest<PuniClaudeCliAgentSpec>> = {},
) {
  const remembered: { sessions: PuniSessionHandle[]; pids: number[]; progress: unknown[] } = {
    sessions: [],
    pids: [],
    progress: [],
  };
  const round: PuniAdapterRoundRequest<PuniClaudeCliAgentSpec> = {
    profile,
    session: {},
    telemetry: { kind: 'off' },
    executionKey: 'k-1' as PuniExecutionKey,
    conversation: {
      kind: 'opening',
      id: '0c4a1c6e-7a9b-5d3e-9f00-1b2c3d4e5f60' as PuniConversationId,
    },
    ask: { kind: 'task' },
    task: 'write',
    instructions: 'Write a text.',
    input: { topic: 'tea' },
    replySchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
    workspace: { kind: 'workspace', directory: tmpdir(), environment: { PUNI_PUSH: 'forbidden' } },
    ambient,
    credential: () => Promise.resolve('sk-test'),
    reportProgress: (progress) => remembered.progress.push(progress),
    rememberSession: (session) => {
      remembered.sessions.push(session);
      return Promise.resolve();
    },
    rememberProcess: (pid) => {
      remembered.pids.push(pid);
      return Promise.resolve();
    },
    ...overrides,
  };
  return { round, remembered };
}

/** The key Claude Code's stream gives its final text under. */
const textKey = 'result';

const success = (reply: unknown) =>
  JSON.stringify({
    type: 'result',
    subtype: 'success',
    is_error: false,
    [textKey]: 'done',
    structured_output: reply,
    usage: { input_tokens: 10, output_tokens: 5 },
    total_cost_usd: 0.01,
  });

describe('[p20] the Claude Code CLI agent', () => {
  test('a conversation id that is not a UUID opens a session under one fixed UUID made from it', async () => {
    const claude = fakeClaude();
    const agent = createClaudeCliAgent();
    const ambient = { PATH: process.env['PATH'] ?? '', HOME: tmpdir() };
    const id = '3f2b9c1e-run-task/010#1' as PuniConversationId;
    const { round, remembered } = roundOf(profileOf(claude.command), ambient, {
      conversation: { kind: 'opening', id },
    });
    claude.answer(success({ text: 'green tea' }));

    await agent.performRound(round, new AbortController().signal);

    const args = claude.args();
    const session = args[args.indexOf('--session-id') + 1] ?? '';
    expect(session).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
    );
    expect(remembered.sessions.map(String)).toEqual([session]);
    expect(String(claudeSessionOf(id))).toBe(session);
    expect(String(claudeSessionOf('0c4a1c6e-7a9b-5d3e-9f00-1b2c3d4e5f60'))).toBe(
      '0c4a1c6e-7a9b-5d3e-9f00-1b2c3d4e5f60',
    );
  });

  test('opens a session of its own, holds the reply to the schema, and keeps credentials out', async () => {
    const claude = fakeClaude();
    const agent = createClaudeCliAgent();
    const ambient = {
      PATH: process.env['PATH'] ?? '',
      HOME: tmpdir(),
      ANTHROPIC_API_KEY: 'from-the-host',
      SECRET_LEAK: 'x',
    };
    const { round, remembered } = roundOf(profileOf(claude.command), ambient);
    claude.answer(success({ text: 'green tea' }));

    const outcome = await agent.performRound(round, new AbortController().signal);

    expect(outcome).toEqual({
      kind: 'replied',
      reply: { text: 'green tea' },
      receipt: {
        model: 'haiku',
        login: { billing: 'unknown', method: 'claude' },
        usage: { inputTokens: 10, outputTokens: 5, costUsd: 0.01 },
      },
    });
    expect(remembered.sessions.map(String)).toEqual(['0c4a1c6e-7a9b-5d3e-9f00-1b2c3d4e5f60']);
    expect(remembered.pids).toHaveLength(1);
    expect(remembered.progress).toEqual([
      { kind: 'text', text: 'brewing' },
      { kind: 'tool', text: 'Read' },
    ]);
    const args = claude.args();
    expect(args.slice(0, 4)).toEqual(['-p', '--output-format', 'stream-json', '--verbose']);
    expect(args[args.indexOf('--json-schema') + 1]).toBe(JSON.stringify(round.replySchema));
    expect(args[args.indexOf('--allowedTools') + 1]).toBe('Read,Glob,Grep,Edit,Write,NotebookEdit');
    expect(args[args.indexOf('--setting-sources') + 1]).toBe('');
    expect(args[args.indexOf('--session-id') + 1]).toBe('0c4a1c6e-7a9b-5d3e-9f00-1b2c3d4e5f60');
    expect(args).toContain('dontAsk');
    expect(claude.prompt()).toContain('Write a text.\n\nThe input:');
    expect(claude.env()).toBe('PUNI_PUSH=forbidden\n');
  });

  test('a confined round starts the agent under bwrap, saving its session in the configuration it resumes from', async () => {
    const claude = fakeClaude();
    const scratch = dirname(claude.command);
    const hostTemporary = mkdtempSync('/tmp/puni-host-');
    directories.push(hostTemporary);
    // Outside /tmp, which the confined round's private /tmp would hide.
    const here = realpathSync(import.meta.dir);
    const parent = here.startsWith('/tmp/') ? realpathSync(homedir()) : here;
    const configuration = mkdtempSync(join(parent, 'puni-claude-configuration-'));
    directories.push(configuration);
    const { round } = roundOf(
      profileOf(claude.command),
      { PATH: process.env['PATH'] ?? '', CLAUDE_CONFIG_DIR: configuration },
      {
        confine: 'toWorkspace',
        workspace: { kind: 'worktree', directory: scratch, environment: {} },
      },
    );
    claude.answer(success({ text: 'green tea' }));

    const outcome = await createClaudeCliAgent().performRound(round, new AbortController().signal);

    expect(outcome).toMatchObject({ kind: 'replied', reply: { text: 'green tea' } });
    expect(claude.tmpListing()).not.toContain(basename(hostTemporary));
    expect(readFileSync(join(configuration, 'projects', 'session.jsonl'), 'utf8')).toBe('saved\n');
  });

  test("gives the workspace's AGENTS.md as system prompt, since its own settings sources are off", async () => {
    const claude = fakeClaude();
    const directory = mkdtempSync(join(tmpdir(), 'puni-claude-agents-'));
    directories.push(directory);
    // The stand-in logs one argument a line, so this AGENTS.md is one line.
    writeFileSync(join(directory, 'AGENTS.md'), 'Fail loudly.');
    const { round } = roundOf(
      profileOf(claude.command),
      { PATH: process.env['PATH'] ?? '' },
      {
        workspace: { kind: 'workspace', directory, environment: {} },
      },
    );
    claude.answer(success({ text: 'green tea' }));
    await createClaudeCliAgent().performRound(round, new AbortController().signal);
    const args = claude.args();
    expect(args[args.indexOf('--append-system-prompt') + 1]).toBe('Fail loudly.');
  });

  test('a workspace without AGENTS.md appends no system prompt', async () => {
    const claude = fakeClaude();
    const directory = mkdtempSync(join(tmpdir(), 'puni-claude-agents-'));
    directories.push(directory);
    const { round } = roundOf(
      profileOf(claude.command),
      { PATH: process.env['PATH'] ?? '' },
      {
        workspace: { kind: 'workspace', directory, environment: {} },
      },
    );
    claude.answer(success({ text: 'green tea' }));
    await createClaudeCliAgent().performRound(round, new AbortController().signal);
    expect(claude.args()).not.toContain('--append-system-prompt');
  });

  test('its receipt names the model Claude Code says answered, not the alias the profile gave', async () => {
    const claude = fakeClaude();
    const { round } = roundOf(profileOf(claude.command), { PATH: process.env['PATH'] ?? '' });
    const answered = JSON.parse(success({ text: 'green tea' })) as Record<string, unknown>;
    claude.answer(
      JSON.stringify({
        ...answered,
        modelUsage: {
          'claude-haiku-9-small': { inputTokens: 3, outputTokens: 1 },
          'claude-haiku-9-20990101': { inputTokens: 10, outputTokens: 5 },
        },
      }),
    );

    const outcome = await createClaudeCliAgent().performRound(round, new AbortController().signal);

    expect(outcome).toMatchObject({ receipt: { model: 'claude-haiku-9-20990101' } });
  });

  test('continues a session with the refusal, and passes a secret as the variable its use names', async () => {
    const claude = fakeClaude();
    const agent = createClaudeCliAgent();
    claude.answer(success({ text: 'oolong' }));
    const { round } = roundOf(
      profileOf(claude.command, {
        source: 'secret',
        ref: { provider: 'env', path: 'KEY' },
        use: 'apiKey',
      }),
      { PATH: process.env['PATH'] ?? '' },
      {
        conversation: {
          kind: 'continuing',
          id: 'c' as PuniConversationId,
          session: 's-1' as PuniSessionHandle,
        },
        ask: { kind: 'refusal', reason: 'coffee is not tea' },
      },
    );

    await agent.performRound(round, new AbortController().signal);

    const args = claude.args();
    expect(args[args.indexOf('--resume') + 1]).toBe('s-1');
    expect(claude.prompt()).toContain('Your reply was refused: coffee is not tea');
    expect(claude.env()).toBe('ANTHROPIC_API_KEY=sk-test\nPUNI_PUSH=forbidden\n');
  });

  test("tells Claude Code its round's run, in its telemetry and on every request", async () => {
    const claude = fakeClaude();
    const agent = createClaudeCliAgent();
    claude.answer(success({ text: 'oolong' }));
    const session = { 'puni.run.id': 'run-1', 'gen_ai.request.model': 'a,b=c' };
    const gateway = {
      ...profileOf(claude.command),
      endpoint: { kind: 'gateway', baseUrl: 'https://gateway.example.test' },
    } as const;
    const { round } = roundOf(gateway, { PATH: process.env['PATH'] ?? '' }, { session });

    await agent.performRound(round, new AbortController().signal);

    expect(claude.attributes()).toBe('puni.run.id=run-1,gen_ai.request.model=a%2Cb%3Dc');
    expect(claude.headers()).toBe('x-puni-run-id: run-1\nx-puni-gen-ai-request-model: a%2Cb%3Dc');
  });

  test("tells a vendor nothing of the round's run: no headers leave without a gateway", async () => {
    const claude = fakeClaude();
    const agent = createClaudeCliAgent();
    claude.answer(success({ text: 'oolong' }));
    const { round } = roundOf(
      profileOf(claude.command),
      { PATH: process.env['PATH'] ?? '' },
      { session: { 'puni.run.id': 'run-1' } },
    );

    await agent.performRound(round, new AbortController().signal);

    expect(claude.attributes()).toBe('puni.run.id=run-1');
    expect(claude.headers()).toBe('');
  });

  test("sends Claude Code's logs, metrics and traces, with all their content, to the round's collector", async () => {
    const claude = fakeClaude();
    claude.answer(success({ text: 'oolong' }));
    const { round } = roundOf(
      profileOf(claude.command),
      { PATH: process.env['PATH'] ?? '' },
      { telemetry: { kind: 'on', endpoint: 'http://127.0.0.1:4318', traceparent: 'tp-1' } },
    );

    await createClaudeCliAgent().performRound(round, new AbortController().signal);

    expect(claude.telemetry().split('\n').slice(0, -1)).toEqual([
      'CLAUDE_CODE_ENABLE_TELEMETRY=1',
      'CLAUDE_CODE_ENHANCED_TELEMETRY_BETA=1',
      'OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318',
      'OTEL_EXPORTER_OTLP_PROTOCOL=http/protobuf',
      'OTEL_LOGS_EXPORTER=otlp',
      'OTEL_LOG_ASSISTANT_RESPONSES=1',
      'OTEL_LOG_RAW_API_BODIES=1',
      'OTEL_LOG_TOOL_CONTENT=1',
      'OTEL_LOG_TOOL_DETAILS=1',
      'OTEL_LOG_USER_PROMPTS=1',
      'OTEL_METRICS_EXPORTER=otlp',
      'OTEL_TRACES_EXPORTER=otlp',
      'TRACEPARENT=tp-1',
    ]);
  });

  test('a round whose telemetry is off gives Claude Code no telemetry setting', async () => {
    const claude = fakeClaude();
    claude.answer(success({ text: 'oolong' }));
    const { round } = roundOf(profileOf(claude.command), { PATH: process.env['PATH'] ?? '' });

    await createClaudeCliAgent().performRound(round, new AbortController().signal);

    expect(claude.telemetry()).toBe('');
  });

  test('a round with no session sets neither its telemetry nor its headers', async () => {
    const claude = fakeClaude();
    const agent = createClaudeCliAgent();
    claude.answer(success({ text: 'oolong' }));
    const { round } = roundOf(profileOf(claude.command), { PATH: process.env['PATH'] ?? '' });

    await agent.performRound(round, new AbortController().signal);

    expect(claude.attributes()).toBe('');
    expect(claude.headers()).toBe('');
  });

  test('takes a prompt longer than Linux lets one argument be', async () => {
    const claude = fakeClaude();
    claude.answer(success({ text: 'oolong' }));
    const { round } = roundOf(
      profileOf(claude.command),
      { PATH: process.env['PATH'] ?? '' },
      { input: { topic: 'x'.repeat(200_000) } },
    );

    const outcome = await createClaudeCliAgent().performRound(round, new AbortController().signal);

    expect(outcome).toMatchObject({ kind: 'replied', reply: { text: 'oolong' } });
    expect(claude.prompt()).toContain('x'.repeat(200_000));
  });

  test('a login error blocks the round; a missing command blocks it naming the command', async () => {
    const claude = fakeClaude();
    const agent = createClaudeCliAgent();
    claude.answer(
      JSON.stringify({
        type: 'result',
        subtype: 'success',
        is_error: true,
        [textKey]: 'Not logged in · Please run /login',
      }),
    );
    const { round } = roundOf(profileOf(claude.command), { PATH: process.env['PATH'] ?? '' });
    const missing = roundOf(profileOf(join(tmpdir(), 'no-such-claude')), {});

    expect(await agent.performRound(round, new AbortController().signal)).toMatchObject({
      kind: 'blocked',
      by: { kind: 'login' },
    });
    expect(await agent.performRound(missing.round, new AbortController().signal)).toEqual({
      kind: 'blocked',
      by: { kind: 'agentCommand', command: join(tmpdir(), 'no-such-claude') },
    });
  });

  test('a round its step stops is cancelled, its agent stopped', async () => {
    const claude = fakeClaude();
    const agent = createClaudeCliAgent();
    const { round } = roundOf(profileOf(claude.command), { PATH: process.env['PATH'] ?? '' });
    const controller = new AbortController();
    claude.answer('sleep');

    const outcome = agent.performRound(round, controller.signal);
    await Bun.sleep(200);
    controller.abort();

    expect(await outcome).toEqual({ kind: 'cancelled' });
  });

  test('an agent that ignores SIGTERM is killed, with its process group, after a grace', async () => {
    const claude = fakeClaude();
    const { round } = roundOf(profileOf(claude.command), { PATH: process.env['PATH'] ?? '' });
    const controller = new AbortController();
    claude.answer('stubborn');
    const started = Date.now();

    const outcome = createClaudeCliAgent().performRound(round, controller.signal);
    await Bun.sleep(200);
    controller.abort();

    expect(await outcome).toEqual({ kind: 'cancelled' });
    expect(Date.now() - started).toBeLessThan(5000);
  }, 15_000);

  test('a stop that comes while puni keeps the pid still stops the agent', async () => {
    const claude = fakeClaude();
    const controller = new AbortController();
    const { round } = roundOf(
      profileOf(claude.command),
      { PATH: process.env['PATH'] ?? '' },
      {
        rememberProcess: () => {
          controller.abort();
          return Promise.resolve();
        },
      },
    );
    claude.answer('sleep');
    const started = Date.now();

    expect(await createClaudeCliAgent().performRound(round, controller.signal)).toEqual({
      kind: 'cancelled',
    });
    expect(Date.now() - started).toBeLessThan(5000);
  }, 15_000);

  test('names the account of its login by a hash of its address, never the address', async () => {
    const claude = fakeClaude();
    claude.authenticate('{"authMethod":"claude.ai","email":"Someone@Example.test"}');

    const observed = await createClaudeCliAgent().observeLogin(profileOf(claude.command), {
      PATH: process.env['PATH'] ?? '',
    });

    const hash = new Bun.CryptoHasher('sha256').update('someone@example.test').digest('hex');
    expect(observed).toEqual({
      kind: 'observed',
      login: {
        billing: 'subscription',
        method: 'claude.ai',
        account: `sha256:${hash.slice(0, 16)}`,
      },
    });
    expect(JSON.stringify(observed)).not.toContain('xample');
  });

  test('observes a slow login without holding the event loop', async () => {
    const claude = fakeClaude();
    claude.authenticate('{"authMethod":"claude.ai"}');
    claude.slow();
    const observe = () =>
      createClaudeCliAgent().observeLogin(profileOf(claude.command), {
        PATH: process.env['PATH'] ?? '',
      });

    expect(await ticksDuring(observe)).toBeGreaterThan(10);
  });

  test('observes the login a round would bill without performing', async () => {
    const claude = fakeClaude();
    const agent = createClaudeCliAgent();
    const observe = (auth: string) => {
      claude.authenticate(auth);
      return agent.observeLogin(profileOf(claude.command), { PATH: process.env['PATH'] ?? '' });
    };

    expect(await observe('{"authMethod":"claude.ai","subscriptionType":"max"}')).toEqual({
      kind: 'observed',
      login: { billing: 'subscription', method: 'claude.ai' },
    });
    expect(await observe('{"authMethod":"api_key"}')).toEqual({
      kind: 'observed',
      login: { billing: 'metered', method: 'api_key' },
    });
    expect(await observe('{"authMethod":"none"}')).toMatchObject({
      kind: 'blocked',
      by: { kind: 'login', found: 'none' },
    });
    expect(
      await agent.observeLogin(
        profileOf(claude.command, {
          source: 'secret',
          ref: { provider: 'env', path: 'K' },
          use: 'subscriptionToken',
        }),
        {},
      ),
    ).toEqual({
      kind: 'observed',
      login: { billing: 'subscription', method: 'subscriptionToken' },
    });
  });
});

describe('[p20] an agent command that cannot run', () => {
  test('a command that is there but not executable blocks the round naming it, as a missing one does', async () => {
    const { command } = fakeClaude();
    chmodSync(command, 0o644);
    const { round } = roundOf(profileOf(command), {});

    expect(await createClaudeCliAgent().performRound(round, new AbortController().signal)).toEqual({
      kind: 'blocked',
      by: { kind: 'agentCommand', command },
    });
  });
});
