import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { WorkflowDescription } from '@puni-monorepo/shared-workflow';
import { httpAgents, performApiRound } from './api-rounds.test-host';
import { type InProcessPuni, openInProcessPuni } from './in-process.test-host';

let puni: InProcessPuni;
/** Every agent task of every workflow puni ships, as `workflow describe` gives it. */
let tasks: { readonly id: string; readonly schema: Record<string, unknown> }[];

beforeAll(async () => {
  puni = openInProcessPuni();
  tasks = [];
  for (const workflow of ['build', 'plan', 'review']) {
    const run = await puni.run(['workflow', 'describe', workflow], '/');
    expect(run.stderr).toBe('');
    const described = JSON.parse(run.stdout) as WorkflowDescription;
    for (const { id, kind, replySchema } of described.tasks) {
      if (kind === 'agent') tasks.push({ id: `${workflow} ${id}`, schema: replySchema ?? {} });
    }
  }
});

afterAll(async () => {
  await puni.close();
});

describe('the reply schemas of the shipped workflows', () => {
  test('there are some', () => {
    expect(tasks.length).toBeGreaterThan(0);
  });

  test.each(httpAgents)('api %s sends every one of them to its provider', async (agent) => {
    for (const { id, schema } of tasks) {
      const { outcome, sent } = await performApiRound(agent, schema);
      expect([id, outcome.kind]).toEqual([id, 'failed']);
      const [body = ''] = sent;
      const request = JSON.parse(body) as Record<string, unknown>;
      const told = ['messages', 'system'];
      const holding = Object.entries(request).filter(([key]) => !told.includes(key));
      for (const key of Object.keys(schema['properties'] ?? {})) {
        expect([id, JSON.stringify(holding).includes(`"${key}"`)]).toEqual([id, true]);
      }
    }
  });
});
