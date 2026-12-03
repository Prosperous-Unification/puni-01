import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { strictReplySchema } from '@puni-monorepo/shared-adapters';
import { planTargets } from '@puni-monorepo/shared-plan';
import type { WorkflowDescription } from '@puni-monorepo/shared-workflow';
import { cloudAgents, httpAgents, performApiRound } from './api-rounds.test-host';
import { type InProcessPuni, openInProcessPuni } from './in-process.test-host';

const nodes = ['draft', 'find', 'merge', 'score', 'verify', 'review'] as const;
let puni: InProcessPuni;
let described: WorkflowDescription;

beforeAll(async () => {
  puni = openInProcessPuni();
  const run = await puni.run(['workflow', 'describe', 'plan'], '/');
  expect(run.stderr).toBe('');
  described = JSON.parse(run.stdout) as WorkflowDescription;
});

afterAll(async () => {
  await puni.close();
});

const routesFrom = (from: string) =>
  (described.routes ?? []).filter((route) => route.from === from).map(({ to }) => to);
const schemaOf = (node: string) => described.tasks.find(({ id }) => id === node)?.replySchema ?? {};

describe('what describe says of plan', () => {
  test.each(nodes)('%s may be tried again, go where the table says, and nowhere else', (node) => {
    expect(routesFrom(node).sort()).toEqual([...new Set([node, ...planTargets[node]])].sort());
  });

  test('the rest goes straight on, but a remote that moved', () => {
    expect(routesFrom('__start__')).toEqual(['context']);
    expect(routesFrom('context')).toEqual(['draft']);
    expect(routesFrom('file')).toEqual(['check']);
    expect(routesFrom('check')).toEqual(['publish']);
    expect(routesFrom('publish').sort()).toEqual(['__end__', 'file']);
  });

  test('only a person performs the review, and no agent is named', () => {
    const agents = described.tasks.filter(({ kind }) => kind === 'agent');
    expect(
      agents.map(({ id, performer, pin, profileHint }) => [id, performer, pin, profileHint]).sort(),
    ).toEqual([
      ['draft', 'agent', undefined, 'propose'],
      ['find', 'agent', undefined, 'propose'],
      ['merge', 'agent', undefined, 'propose'],
      ['review', 'person', 'handOut', undefined],
      ['score', 'agent', undefined, 'score'],
      ['verify', 'agent', undefined, 'score'],
    ]);
    expect(described.revision).toBe(1);
  });
});

describe('the reply schemas of plan', () => {
  test.each(nodes)('%s has a strict form with no union', (node) => {
    const strict = strictReplySchema(schemaOf(node));
    expect(strict).toHaveProperty('schema');
    expect(JSON.stringify(strict)).not.toMatch(/"(?:anyOf|oneOf)"/u);
  });

  test.each(httpAgents)('api %s sends every one of them to its provider', async (agent) => {
    for (const node of nodes) {
      const { outcome, sent } = await performApiRound(agent, schemaOf(node));
      expect([node, outcome.kind]).toEqual([node, 'failed']);
      const request = JSON.parse(sent[0] ?? '') as Record<string, unknown>;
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
});
