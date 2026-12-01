import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  AgentProfile,
  AgentRound,
  ConversationId,
  ExecutionKey,
  SessionHandle,
} from '@puni-monorepo/shared-ports';
import { strictSchema } from './agent-processes.repository';
import { type CodexCliSpec, createCodexCliAgent } from './codex-cli-agent.repository';

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

/**
 * A stand-in `codex`: `login status` says what `login` gave it; `exec` writes its arguments, the
 * schema file it was given and its credential variables beside it, then streams a thread, a
 * message and its usage, or the failure `fail` gave it.
 */
function fakeCodex() {
  const root = mkdtempSync(join(tmpdir(), 'puni-fake-codex-'));
  directories.push(root);
  const command = join(root, 'codex');
  writeFileSync(
    command,
    `#!/bin/sh
if [ "$1" = login ]; then cat '${root}/login' >&2; exit "$(cat '${root}/login-code')"; fi
printf '%s\\n' "$@" > '${root}/args'
while [ "$#" -gt 0 ]; do if [ "$1" = --output-schema ]; then cp "$2" '${root}/schema'; fi; shift; done
env | grep -E '^(CODEX|OPENAI|PUNI_PUSH)' | sort > '${root}/env'
echo '{"type":"thread.started","thread_id":"0190aaaa-bbbb-7ccc-8ddd-eeeeffff0000"}'
echo '{"type":"turn.started"}'
if [ -f '${root}/fail' ]; then echo "{\\"type\\":\\"turn.failed\\",\\"error\\":{\\"message\\":\\"$(cat '${root}/fail')\\"}}"; exit 1; fi
echo '{"type":"item.completed","item":{"type":"command_execution"}}'
echo "{\\"type\\":\\"item.completed\\",\\"item\\":{\\"type\\":\\"agent_message\\",\\"text\\":$(cat '${root}/message')}}"
echo '{"type":"turn.completed","usage":{"input_tokens":100,"output_tokens":7}}'
`,
  );
  chmodSync(command, 0o755);
  return {
    command,
    say: (text: string) => {
      writeFileSync(join(root, 'message'), JSON.stringify(text));
    },
    fail: (text: string) => {
      writeFileSync(join(root, 'fail'), text);
    },
    login: (text: string, code: number) => {
      writeFileSync(join(root, 'login'), text);
      writeFileSync(join(root, 'login-code'), String(code));
    },
    args: () => readFileSync(join(root, 'args'), 'utf8').split('\n').slice(0, -1),
    schema: (): unknown => JSON.parse(readFileSync(join(root, 'schema'), 'utf8')),
    env: () => readFileSync(join(root, 'env'), 'utf8'),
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
  }) as unknown as AgentProfile<CodexCliSpec>;

const schema = {
  type: 'object',
  properties: { tea: { type: 'string' }, note: { type: 'string' } },
  required: ['tea'],
};

function roundOf(
  profile: AgentProfile<CodexCliSpec>,
  overrides: Partial<AgentRound<CodexCliSpec>> = {},
) {
  const sessions: SessionHandle[] = [];
  const round: AgentRound<CodexCliSpec> = {
    profile,
    executionKey: 'k' as ExecutionKey,
    conversation: { kind: 'opening', id: 'c' as ConversationId },
    ask: { kind: 'task' },
    task: 'brew',
    instructions: 'Name a tea.',
    input: {},
    replySchema: schema,
    workspace: { directory: tmpdir(), environment: { PUNI_PUSH: 'allowed' } },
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

describe('the Codex CLI agent', () => {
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
        note: { anyOf: [{ type: 'string' }, { type: 'null' }] },
      },
      required: ['tea', 'note'],
      additionalProperties: false,
    });
    const args = codex.args();
    expect(args.slice(0, 2)).toEqual(['exec', '--json']);
    expect(args).toContain('workspace-write');
    expect(args).toContain('approval_policy="never"');
    expect(args).toContain('model_reasoning_effort="low"');
    expect(codex.env()).toBe('PUNI_PUSH=allowed\n');
  });

  test('resumes the thread with the refusal; a failed login blocks the round', async () => {
    const codex = fakeCodex();
    codex.say('{"tea":"Sencha"}');
    const { round } = roundOf(profileOf(codex.command), {
      conversation: {
        kind: 'continuing',
        id: 'c' as ConversationId,
        session: 't-1' as SessionHandle,
      },
      ask: { kind: 'refusal', reason: 'not green' },
    });

    await createCodexCliAgent().performRound(round, new AbortController().signal);
    const args = codex.args();
    codex.fail('unexpected status 401 Unauthorized: Missing bearer');
    const failed = await createCodexCliAgent().performRound(
      roundOf(profileOf(codex.command)).round,
      new AbortController().signal,
    );

    expect(args.slice(0, 2)).toEqual(['exec', 'resume']);
    expect(args).toContain('t-1');
    expect(args.join('\n')).toContain('Your reply was refused: not green');
    expect(failed).toMatchObject({ kind: 'blocked', by: { kind: 'login' } });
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

describe('a strict reply schema', () => {
  test('requires every property, lets the optional ones be null, and drops those nulls again', () => {
    const derived = strictSchema({
      type: 'object',
      properties: {
        items: {
          type: 'array',
          items: {
            type: 'object',
            properties: { n: { type: 'number' }, why: { type: 'string' } },
            required: ['n'],
          },
        },
      },
      required: ['items'],
    });
    if ('problem' in derived) throw new Error(derived.problem);

    expect(
      derived.relax({
        items: [
          { n: 1, why: null },
          { n: 2, why: 'two' },
        ],
      }),
    ).toEqual({
      items: [{ n: 1 }, { n: 2, why: 'two' }],
    });
    expect(derived.strict).toMatchObject({
      required: ['items'],
      additionalProperties: false,
      properties: { items: { items: { required: ['n', 'why'], additionalProperties: false } } },
    });
    expect(strictSchema({ type: 'string' })).toEqual({
      problem: 'the reply schema is not an object with properties, so no strict form of it exists',
    });
  });
});
