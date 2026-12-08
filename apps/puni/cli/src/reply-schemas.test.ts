import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { strictReplySchema } from '@puni-monorepo/shared-adapters';
import type { PuniWorkflowDescription } from '@puni-monorepo/shared-workflow';
import * as builtins from '@puni-monorepo/workflow-builtins';
import { cloudAgents, httpAgents, performApiRound } from './api-rounds.test-host';
import { type PuniTestInProcessCli, openInProcessPuni } from './in-process.test-host';

let puni: PuniTestInProcessCli;
/** Every agent task of every workflow puni ships, as `workflow describe` gives it, and the build host's rounds. */
let tasks: { readonly id: string; readonly schema: Record<string, unknown> }[];

beforeAll(async () => {
  puni = openInProcessPuni();
  tasks = [];
  const shipped = Object.entries(builtins)
    .filter(([key]) => key.endsWith('Workflow'))
    .map(([, workflow]) => (workflow as { name: string }).name);
  expect(shipped).toContain('plan');
  for (const workflow of shipped) {
    const run = await puni.run(['workflow', 'describe', workflow], '/');
    expect(run.stderr).toBe('');
    const described = JSON.parse(run.stdout) as PuniWorkflowDescription;
    for (const { id, kind, replySchema } of described.tasks) {
      if (kind === 'agent') tasks.push({ id: `${workflow} ${id}`, schema: replySchema ?? {} });
    }
  }
  for (const [id, schema] of Object.entries(builtins.buildHostReplies)) {
    tasks.push({ id: `build host ${id}`, schema });
  }
});

afterAll(async () => {
  await puni.close();
});

describe('[p20] the reply schemas of the shipped workflows', () => {
  test('include the draft of plan and the rounds the build host performs', () => {
    const ids = tasks.map(({ id }) => id);
    for (const id of ['plan draft', 'build host leaf', 'build host score-leaf']) {
      expect(ids).toContain(id);
    }
  });

  test('each has a strict form with no union', () => {
    for (const { id, schema } of tasks) {
      const strict = strictReplySchema(schema);
      expect([id, 'schema' in strict]).toEqual([id, true]);
      expect([id, /"(?:anyOf|oneOf)"/u.test(JSON.stringify(strict))]).toEqual([id, false]);
    }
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

  test.each(cloudAgents)('api %s builds a request for every one of them', async (agent) => {
    for (const { id, schema } of tasks) {
      const { outcome } = await performApiRound(agent, schema);
      expect([id, outcome.kind]).toEqual([id, 'cancelled']);
    }
  });

  test('api vertex builds none for a union, so the test above can fail', async () => {
    const one = (name: string) => ({ type: 'object', properties: { [name]: { type: 'string' } } });
    const union = { type: 'object', properties: { a: { anyOf: [one('b'), one('c')] } } };
    expect((await performApiRound('vertex', union)).outcome.kind).toBe('unsupported');
  });
});
