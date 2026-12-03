import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { strictReplySchema } from '@puni-monorepo/shared-adapters';
import {
  type ApiAgentName,
  apiAgentNames,
  createApiChatAgent,
} from '@puni-monorepo/shared-adapters/api-agents';
import { inspectionTargets } from '@puni-monorepo/shared-inspection';
import type {
  AgentRound,
  ConversationId,
  ExecutionKey,
  WorkflowDescription,
} from '@puni-monorepo/shared-workflow';
import { type InProcessPuni, openInProcessPuni } from './in-process.test-host';

const nodes = ['ask', 'assess', 'interview', 'reassess', 'conclude'] as const;
let puni: InProcessPuni;
let described: WorkflowDescription;

beforeAll(async () => {
  puni = openInProcessPuni();
  const run = await puni.run(['workflow', 'describe', 'inspect'], '/');
  expect(run.stderr).toBe('');
  described = JSON.parse(run.stdout) as WorkflowDescription;
});

afterAll(async () => {
  await puni.close();
});

const routesFrom = (from: string) =>
  (described.routes ?? []).filter((route) => route.from === from).map(({ to }) => to);
const schemaOf = (node: string) => described.tasks.find(({ id }) => id === node)?.replySchema ?? {};

describe('what describe says of inspect', () => {
  test.each(nodes)('%s may go where the route table says, and nowhere else', (node) => {
    const accepted = routesFrom(node).filter((to) => to !== node);
    const table = inspectionTargets[node].filter((to) => to !== node);
    expect(accepted.sort()).toEqual([...table].sort());
  });

  test.each(nodes)('%s may be tried again', (node) => {
    expect(routesFrom(node)).toContain(node);
  });

  test('the rest goes straight on, but a remote that moved', () => {
    expect(routesFrom('__start__')).toEqual(['context']);
    expect(routesFrom('context')).toEqual(['ask']);
    expect(routesFrom('file')).toEqual(['check']);
    expect(routesFrom('check')).toEqual(['publish']);
    expect(routesFrom('publish').sort()).toEqual(['__end__', 'file']);
  });

  test('only a person performs the interview, and no agent is named', () => {
    const agents = described.tasks.filter(({ kind }) => kind === 'agent');
    expect(
      agents.map(({ id, performer, pin, profileHint }) => [id, performer, pin, profileHint]).sort(),
    ).toEqual([
      ['ask', 'agent', undefined, 'propose'],
      ['assess', 'agent', undefined, 'score'],
      ['conclude', 'agent', undefined, 'propose'],
      ['interview', 'person', 'handOut', undefined],
      ['reassess', 'agent', undefined, 'propose'],
    ]);
    expect(described.revision).toBe(1);
  });
});

/** The secret the fake rounds are given, in a form no check takes for a real one. */
const credential = { source: 'secret', ref: { provider: 'env', path: 'KEY' }, use: 'apiKey' };

/**
 * Performs one round of `agent` with `replySchema`, and answers its outcome and every body it sent.
 * A cloud's round is stopped once its request is built, so none is sent.
 */
async function perform(agent: ApiAgentName, replySchema: Readonly<Record<string, unknown>>) {
  const sent: string[] = [];
  const stop = new AbortController();
  const fetcher = async (input: string | URL | Request, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input.toString(), init);
    sent.push(await request.text());
    return new Response('{}', { status: 400, headers: { 'content-type': 'application/json' } });
  };
  const cloud = { bedrock: 'aws', vertex: 'gcp' }[agent as string];
  const round = {
    profile: {
      name: 'api',
      agent: { strategy: 'api', agent },
      model: { model: 'gemini-test' },
      credential: cloud === undefined ? credential : { source: 'cloudIdentity', cloud },
      endpoint:
        agent === 'openaiCompatible'
          ? { kind: 'gateway', baseUrl: 'http://gateway.test/v1' }
          : { kind: 'vendor' },
      permissions: {
        subscriptionLogin: 'forbidden',
        push: 'forbidden',
        pullRequest: 'forbidden',
        tools: { read: 'allowed', edit: 'forbidden', execute: 'forbidden', fetch: 'forbidden' },
      },
      limits: { refusals: 3, roundTimeoutMs: 1000 },
    },
    executionKey: 'k' as ExecutionKey,
    conversation: { kind: 'opening', id: 'c' as ConversationId },
    ask: { kind: 'task' },
    task: 'ask',
    instructions: 'Ask.',
    input: {},
    replySchema,
    workspace: { kind: 'workspace', directory: '/', environment: {} },
    ambient: { AWS_REGION: 'eu-west-1', AWS_ACCESS_KEY_ID: 'a', AWS_SECRET_ACCESS_KEY: 'a' },
    credential: () => {
      if (cloud !== undefined) stop.abort();
      return Promise.resolve('a-word');
    },
    reportProgress: () => undefined,
    rememberSession: () => Promise.resolve(),
    rememberProcess: () => Promise.resolve(),
  } as unknown as AgentRound<{ strategy: 'api'; agent: ApiAgentName }>;
  const adapter = createApiChatAgent(agent, {
    fetch: Object.assign(fetcher, { preconnect: () => undefined }),
  });
  return { outcome: await adapter.performRound(round, stop.signal), sent };
}

describe('the reply schemas of inspect', () => {
  test.each(nodes)('%s has a strict form with no union', (node) => {
    const strict = strictReplySchema(schemaOf(node));
    expect(strict).toHaveProperty('schema');
    expect(JSON.stringify(strict)).not.toMatch(/"(?:anyOf|oneOf)"/u);
  });

  const http = apiAgentNames.filter((agent) => agent !== 'bedrock' && agent !== 'vertex');
  test.each(http)('api %s sends every one of them to its provider', async (agent) => {
    for (const node of nodes) {
      const { outcome, sent } = await perform(agent, schemaOf(node));
      expect([node, outcome.kind]).toEqual([node, 'failed']);
      const [body = ''] = sent;
      const request = JSON.parse(body) as Record<string, unknown>;
      const told = ['messages', 'system'];
      const holding = Object.entries(request).filter(([key]) => !told.includes(key));
      for (const key of Object.keys(schemaOf(node)['properties'] as object)) {
        expect([node, JSON.stringify(holding).includes(`"${key}"`)]).toEqual([node, true]);
      }
    }
  });

  const clouds = ['bedrock', 'vertex'] as const;
  test.each(clouds)('api %s builds a request for every one of them', async (agent) => {
    for (const node of nodes) {
      const { outcome } = await perform(agent, schemaOf(node));
      expect([node, outcome.kind]).toEqual([node, 'cancelled']);
    }
  });

  test('api vertex builds none for a union, so the test above can fail', async () => {
    const one = (name: string) => ({ type: 'object', properties: { [name]: { type: 'string' } } });
    const union = { type: 'object', properties: { a: { anyOf: [one('b'), one('c')] } } };
    expect((await perform('vertex', union)).outcome.kind).toBe('unsupported');
  });
});
