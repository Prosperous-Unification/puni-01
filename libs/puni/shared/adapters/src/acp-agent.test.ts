import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  PuniAgentProfile,
  PuniAdapterRoundRequest,
  PuniConversationId,
  PuniExecutionKey,
  PuniRoundProgress,
  PuniSessionHandle,
} from '@puni-monorepo/shared-ports';
import { createAcpAgent } from './acp-agent.repository';
import type { PuniAcpAgentSpec } from './acp-session.repository';

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

const host = join(import.meta.dir, 'acp-agent.test-host.ts');

/** A fake ACP agent behaving as `behaviour`, and the calls it logged. */
function fakeAgent(behaviour: string, kinds = '') {
  const root = mkdtempSync(join(tmpdir(), 'puni-fake-acp-'));
  directories.push(root);
  const logPath = join(root, 'log');
  return {
    spec: {
      strategy: 'acp',
      agent: 'fake',
      command: process.execPath,
      args: [host, logPath, behaviour, kinds],
    },
    calls: (): Record<string, unknown>[] =>
      readFileSync(logPath, 'utf8')
        .split('\n')
        .filter((line) => line !== '')
        .map((line) => JSON.parse(line) as Record<string, unknown>),
  };
}

const profileOf = (
  agent: Record<string, unknown>,
  credential: PuniAgentProfile['credential'] = { source: 'hostLogin' },
  model: PuniAgentProfile['model'] = { model: 'haiku', effort: 'low' },
) =>
  ({
    name: 'brewer',
    agent: { ...agent, mode: 'default' },
    model,
    credential,
    endpoint: { kind: 'vendor' },
    permissions: {
      subscriptionLogin: 'allowed',
      push: 'forbidden',
      pullRequest: 'allowed',
      tools: { read: 'allowed', edit: 'allowed', execute: 'forbidden', fetch: 'forbidden' },
    },
    limits: { refusals: 3, roundTimeoutMs: 60_000 },
  }) as unknown as PuniAgentProfile<PuniAcpAgentSpec>;

function roundOf(
  profile: PuniAgentProfile<PuniAcpAgentSpec>,
  overrides: Partial<PuniAdapterRoundRequest<PuniAcpAgentSpec>> = {},
) {
  const remembered: {
    sessions: PuniSessionHandle[];
    pids: number[];
    progress: PuniRoundProgress[];
  } = {
    sessions: [],
    pids: [],
    progress: [],
  };
  const round: PuniAdapterRoundRequest<PuniAcpAgentSpec> = {
    profile,
    session: {},
    telemetry: { kind: 'off' },
    executionKey: 'k-1' as PuniExecutionKey,
    conversation: { kind: 'opening', id: 'c-1' as PuniConversationId },
    ask: { kind: 'task' },
    task: 'brew',
    instructions: 'Name a green tea.',
    input: { colour: 'green' },
    replySchema: { type: 'object', properties: { tea: { type: 'string' } }, required: ['tea'] },
    workspace: { kind: 'workspace', directory: tmpdir(), environment: { PUNI_PUSH: 'forbidden' } },
    ambient: { PATH: process.env['PATH'] ?? '', HOME: tmpdir(), SECRET_LEAK: 'x' },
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

/** Whether the process `pid` still runs. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const agent = createAcpAgent('fake');
const go = () => new AbortController().signal;

describe('the ACP agent client', () => {
  test('[p10] replies from the last fenced JSON block, sets model, effort and mode, and stops its agent', async () => {
    const fake = fakeAgent('reply');
    const { round, remembered } = roundOf(profileOf(fake.spec));

    const outcome = await agent.performRound(round, go());

    expect(outcome).toEqual({
      kind: 'replied',
      reply: { tea: 'sencha' },
      receipt: {
        model: 'haiku',
        login: { billing: 'unknown', method: 'acp:fake' },
        usage: { inputTokens: 7, outputTokens: 3 },
      },
    });
    expect(remembered.sessions.map(String)).toEqual(['fake-session-1']);
    expect(remembered.progress[0]).toEqual({ kind: 'text', text: 'Brewing. ' });
    const calls = fake.calls();
    expect(calls).toContainEqual({ env: ['PUNI_PUSH'] });
    expect(calls).toContainEqual({
      initialize: {
        fs: { readTextFile: false, writeTextFile: false },
        terminal: false,
        auth: { terminal: false },
      },
    });
    expect(calls.filter((call) => 'set' in call)).toEqual([
      { set: 'model', value: 'haiku' },
      { set: 'effort', value: 'low' },
      { set: 'mode', value: 'default' },
    ]);
    expect(calls.some((call) => 'authenticate' in call)).toBe(false);
    expect(String(calls.find((call) => 'prompt' in call)?.['prompt'])).toContain(
      'Name a green tea.\n\nThe input:',
    );
    expect(remembered.pids).toHaveLength(1);
    expect(alive(remembered.pids[0] ?? 0)).toBe(false);
  });

  test("[p30] tells the agent its round's run in its telemetry's resource attributes", async () => {
    const fake = fakeAgent('reply');
    const { round } = roundOf(profileOf(fake.spec), { session: { 'puni.run.id': 'run-1' } });

    await agent.performRound(round, go());

    expect(fake.calls()).toContainEqual({ env: ['PUNI_PUSH', 'OTEL_RESOURCE_ATTRIBUTES'] });
  });

  test("[p20] sends the agent's telemetry to the round's collector, and none when it is off", async () => {
    const on = fakeAgent('reply');
    const { round } = roundOf(profileOf(on.spec), {
      telemetry: { kind: 'on', endpoint: 'http://127.0.0.1:4318', traceparent: 'tp-1' },
    });
    const off = fakeAgent('reply');

    await agent.performRound(round, go());
    await agent.performRound(roundOf(profileOf(off.spec)).round, go());

    expect(on.calls()).toContainEqual({
      env: [
        'PUNI_PUSH',
        'OTEL_METRICS_EXPORTER',
        'OTEL_LOGS_EXPORTER',
        'OTEL_TRACES_EXPORTER',
        'OTEL_EXPORTER_OTLP_PROTOCOL',
        'OTEL_EXPORTER_OTLP_ENDPOINT',
        'TRACEPARENT',
      ],
    });
    expect(off.calls()).toContainEqual({ env: ['PUNI_PUSH'] });
  });

  test('[p10] answers permission requests by the profile tool kinds, never by asking', async () => {
    const fake = fakeAgent('permission', 'read,search,edit,delete,execute,fetch,think,none');
    const { round, remembered } = roundOf(profileOf(fake.spec));

    expect(await agent.performRound(round, go())).toMatchObject({ kind: 'replied' });

    const answers = fake.calls().filter((call) => 'permission' in call);
    expect(answers.map((call) => [call['permission'], call['answer']])).toEqual([
      ['read', { outcome: 'selected', optionId: 'yes' }],
      ['search', { outcome: 'selected', optionId: 'yes' }],
      ['edit', { outcome: 'selected', optionId: 'yes' }],
      ['delete', { outcome: 'selected', optionId: 'yes' }],
      ['execute', { outcome: 'selected', optionId: 'no' }],
      ['fetch', { outcome: 'selected', optionId: 'no' }],
      ['think', { outcome: 'selected', optionId: 'no' }],
      ['none', { outcome: 'selected', optionId: 'no' }],
    ]);
    expect(remembered.progress).toContainEqual({
      kind: 'permission',
      text: 'denied execute: use execute',
    });
    expect(remembered.progress).toContainEqual({ kind: 'tool', text: 'use edit' });
  });

  test('[p10] a forbidden tool the agent completes without asking fails the round, its turn cancelled', async () => {
    const fake = fakeAgent('unasked', 'edit,execute');
    const { round, remembered } = roundOf(profileOf(fake.spec));

    expect(await agent.performRound(round, go())).toEqual({
      kind: 'failed',
      reason:
        'acp fake used execute (use execute) without puni allowing it, though the profile forbids execute; give the profile a mode in which the agent asks before using execute',
    });
    expect(fake.calls()).toContainEqual({ cancel: true });
    expect(remembered.progress.filter((progress) => progress.kind === 'permission')).toHaveLength(
      1,
    );
  });

  test('[p20] allowed tools completed without asking leave the round to reply', async () => {
    const fake = fakeAgent('unasked', 'read,edit');
    const { round } = roundOf(profileOf(fake.spec));

    expect(await agent.performRound(round, go())).toMatchObject({ kind: 'replied' });
    expect(fake.calls()).not.toContainEqual({ cancel: true });
  });

  test('[p20] an agent that ends its turn on a denial fails the round naming the denial', async () => {
    const fake = fakeAgent('stopOnDenial');
    const profile = profileOf(fake.spec);
    const tools = { ...profile.permissions.tools, edit: 'forbidden' } as const;
    const { round } = roundOf({ ...profile, permissions: { ...profile.permissions, tools } });

    expect(await agent.performRound(round, go())).toEqual({
      kind: 'failed',
      reason: 'acp fake ended its turn when puni denied edit: Edit files',
    });
  });

  test('[p20] an agent still working after a denial has its turn cancelled, failing the round', async () => {
    const fake = fakeAgent('wanderOnDenial');
    const profile = profileOf(fake.spec);
    const tools = { ...profile.permissions.tools, edit: 'forbidden' } as const;
    const { round } = roundOf({ ...profile, permissions: { ...profile.permissions, tools } });

    const outcome = await createAcpAgent('fake', { denialGraceMs: 500 }).performRound(round, go());

    expect(outcome).toEqual({
      kind: 'failed',
      reason:
        'acp fake was still working 0.5 s after puni denied edit: Writing to tea.txt, which its profile forbids, so puni cancelled its turn',
    });
    expect(fake.calls()).toContainEqual({ cancel: true });
  });

  test('[p20] text with no JSON is unreadable, the text kept', async () => {
    const fake = fakeAgent('text');
    const { round } = roundOf(profileOf(fake.spec));

    expect(await agent.performRound(round, go())).toMatchObject({
      kind: 'unreadable',
      text: 'Brewing. I would rather not.',
    });
  });

  test('[p20] a round its step stops cancels the turn and stops the agent', async () => {
    const fake = fakeAgent('slow');
    const { round, remembered } = roundOf(profileOf(fake.spec));
    const controller = new AbortController();

    const outcome = agent.performRound(round, controller.signal);
    await Bun.sleep(800);
    controller.abort();

    expect(await outcome).toEqual({ kind: 'cancelled' });
    expect(fake.calls()).toContainEqual({ cancel: true });
    expect(alive(remembered.pids[0] ?? 0)).toBe(false);
  });

  test('[p20] no login, at session/new or at the prompt, blocks the round', async () => {
    for (const behaviour of ['authNew', 'authPrompt']) {
      const fake = fakeAgent(behaviour);
      const { round } = roundOf(profileOf(fake.spec));
      expect(await agent.performRound(round, go())).toMatchObject({
        kind: 'blocked',
        by: { kind: 'login', expected: 'a login of acp fake' },
      });
    }
  });

  test('[p20] a missing command blocks the round naming it', async () => {
    const command = join(tmpdir(), 'no-such-acp-agent');
    const { round } = roundOf(profileOf({ strategy: 'acp', agent: 'fake', command }));

    expect(await agent.performRound(round, go())).toEqual({
      kind: 'blocked',
      by: { kind: 'agentCommand', command },
    });
  });

  test('[p20] an API key secret goes to the agent key method, never a terminal login', async () => {
    const fake = fakeAgent('reply');
    const credential = {
      source: 'secret',
      ref: { provider: 'env', path: 'KEY' },
      use: 'apiKey',
    } as const;
    const { round } = roundOf(profileOf(fake.spec, credential));

    expect(await agent.performRound(round, go())).toMatchObject({ kind: 'replied' });
    expect(fake.calls()).toContainEqual({
      authenticate: 'api-key',
      meta: { 'api-key': 'sk-test' },
    });
    expect(await agent.observeLogin(profileOf(fake.spec, credential), {})).toEqual({
      kind: 'observed',
      login: { billing: 'metered', method: 'apiKey' },
    });
  });

  test("[p30] its receipt names the model the agent says it set, not the profile's alias for it", async () => {
    const fake = fakeAgent('resolves');
    const { round } = roundOf(profileOf(fake.spec));

    const outcome = await agent.performRound(round, go());

    expect(outcome).toMatchObject({ kind: 'replied', receipt: { model: 'claude-haiku-4-5' } });
  });
  test('[p20] sets model and mode through set_model and set_mode on an agent with no config options', async () => {
    const fake = fakeAgent('legacy');
    const { round } = roundOf(profileOf(fake.spec, { source: 'hostLogin' }, { model: 'haiku' }));

    expect(await agent.performRound(round, go())).toMatchObject({ kind: 'replied' });
    const calls = fake.calls();
    expect(calls).toContainEqual({ setModel: 'haiku' });
    expect(calls).toContainEqual({ setMode: 'default' });

    const other = roundOf(profileOf(fake.spec, { source: 'hostLogin' }, { model: 'opus' }));
    expect(await agent.performRound(other.round, go())).toEqual({
      kind: 'failed',
      reason: 'acp fake has no model opus; it offers default, haiku',
    });
  });

  test("[p30] codex refuses an API key, which codex-acp would keep as the host's Codex login", async () => {
    const credential = {
      source: 'secret',
      ref: { provider: 'env', path: 'KEY' },
      use: 'apiKey',
    } as const;
    const codex = createAcpAgent('codex');

    expect(
      await codex.observeLogin(profileOf({ strategy: 'acp', agent: 'codex' }, credential), {}),
    ).toMatchObject({
      kind: 'blocked',
      by: { kind: 'login', expected: 'a host login for acp codex', found: 'apiKey' },
    });
  });

  test('[p20] continues a session the agent can load, its replayed history not taken as the reply', async () => {
    const fake = fakeAgent('load');
    const { round, remembered } = roundOf(profileOf(fake.spec), {
      conversation: {
        kind: 'continuing',
        id: 'c-1' as PuniConversationId,
        session: 's-9' as PuniSessionHandle,
      },
      ask: { kind: 'refusal', reason: 'coffee is not tea' },
    });

    expect(await agent.performRound(round, go())).toMatchObject({
      kind: 'replied',
      reply: { tea: 'sencha' },
    });
    const calls = fake.calls();
    expect(calls).toContainEqual({ load: 's-9' });
    expect(calls.find((call) => 'prompt' in call)?.['session']).toBe('s-9');
    expect(String(calls.find((call) => 'prompt' in call)?.['prompt'])).toStartWith(
      'Your reply was refused: coffee is not tea',
    );
    expect(remembered.sessions).toEqual([]);
  });

  test("[p20] a new session opens with the workspace's AGENTS.md; a loaded one has it already", async () => {
    const directory = mkdtempSync(join(tmpdir(), 'puni-acp-agents-'));
    directories.push(directory);
    writeFileSync(join(directory, 'AGENTS.md'), '# demo\n\nFail loudly.\n');
    const workspace = { kind: 'workspace', directory, environment: {} } as const;
    const fresh = fakeAgent('reply');
    await agent.performRound(roundOf(profileOf(fresh.spec), { workspace }).round, go());
    expect(String(fresh.calls().find((call) => 'prompt' in call)?.['prompt'])).toStartWith(
      'The AGENTS.md of the repository you work in, which binds this task:\n\n# demo\n\nFail loudly.\n\nName a green tea.',
    );
    const loaded = fakeAgent('load');
    const conversation = {
      kind: 'continuing',
      id: 'c-1' as PuniConversationId,
      session: 's-9' as PuniSessionHandle,
    } as const;
    await agent.performRound(
      roundOf(profileOf(loaded.spec), { workspace, conversation }).round,
      go(),
    );
    expect(String(loaded.calls().find((call) => 'prompt' in call)?.['prompt'])).not.toContain(
      'AGENTS.md',
    );
  });

  test('[p20] an agent that cannot load opens a new session carrying the whole task', async () => {
    const fake = fakeAgent('reply');
    const { round, remembered } = roundOf(profileOf(fake.spec), {
      conversation: {
        kind: 'continuing',
        id: 'c-1' as PuniConversationId,
        session: 's-9' as PuniSessionHandle,
      },
      ask: { kind: 'refusal', reason: 'coffee is not tea' },
    });

    expect(await agent.performRound(round, go())).toMatchObject({ kind: 'replied' });
    const prompt = String(fake.calls().find((call) => 'prompt' in call)?.['prompt']);
    expect(prompt).toStartWith('Name a green tea.');
    expect(prompt).toContain('An earlier reply was refused: coffee is not tea');
    expect(remembered.sessions.map(String)).toEqual(['fake-session-1']);
  });

  test('[p20] a model the agent does not offer fails the round naming what it offers', async () => {
    const fake = fakeAgent('reply');
    const { round } = roundOf(profileOf(fake.spec, { source: 'hostLogin' }, { model: 'opus' }));

    expect(await agent.performRound(round, go())).toEqual({
      kind: 'failed',
      reason: 'acp fake has no model opus; it offers default, haiku, sonnet',
    });
  });

  test('[p30] reads only its own spec, and observes a host login as unknown billing', async () => {
    expect(
      agent.readSpec({ strategy: 'acp', agent: 'fake', command: 'x', args: ['--acp'] }),
    ).toEqual({
      value: { strategy: 'acp', agent: 'fake', command: 'x', args: ['--acp'] },
    });
    expect(agent.readSpec({ strategy: 'acp', agent: 'other', command: 'x' })).toEqual({
      problem: 'its agent is not acp fake',
    });
    expect(agent.readSpec({ strategy: 'acp', agent: 'fake' })).toEqual({
      problem: 'names no command that starts fake as an ACP agent',
    });
    expect(await agent.observeLogin(profileOf({ strategy: 'acp', agent: 'fake' }), {})).toEqual({
      kind: 'observed',
      login: { billing: 'unknown', method: 'acp:fake' },
    });
    expect(
      await agent.observeLogin(
        profileOf({ strategy: 'acp', agent: 'fake' }, { source: 'cloudIdentity', cloud: 'aws' }),
        {},
      ),
    ).toMatchObject({ kind: 'blocked', by: { kind: 'login', found: 'cloudIdentity' } });
  });
});

// Hosted qualification range fixture.
