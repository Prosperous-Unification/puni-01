import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { strictReplySchema } from '@puni-monorepo/shared-adapters';
import { inspectionTargets } from '@puni-monorepo/shared-inspection';
import type { WorkflowDescription } from '@puni-monorepo/shared-workflow';
import { cloudAgents, httpAgents, performApiRound } from './api-rounds.test-host';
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

describe('the reply schemas of inspect', () => {
  test.each(nodes)('%s has a strict form with no union', (node) => {
    const strict = strictReplySchema(schemaOf(node));
    expect(strict).toHaveProperty('schema');
    expect(JSON.stringify(strict)).not.toMatch(/"(?:anyOf|oneOf)"/u);
  });

  test.each(httpAgents)('api %s sends every one of them to its provider', async (agent) => {
    for (const node of nodes) {
      const { outcome, sent } = await performApiRound(agent, schemaOf(node));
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

  test.each(cloudAgents)('api %s builds a request for every one of them', async (agent) => {
    for (const node of nodes) {
      const { outcome } = await performApiRound(agent, schemaOf(node));
      expect([node, outcome.kind]).toEqual([node, 'cancelled']);
    }
  });

  test('api vertex builds none for a union, so the test above can fail', async () => {
    const one = (name: string) => ({ type: 'object', properties: { [name]: { type: 'string' } } });
    const union = { type: 'object', properties: { a: { anyOf: [one('b'), one('c')] } } };
    expect((await performApiRound('vertex', union)).outcome.kind).toBe('unsupported');
  });
});
