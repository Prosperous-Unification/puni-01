import { afterEach, describe, expect, test } from 'bun:test';
import { throws } from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHostFileSystem, testEnv } from '@puni-monorepo/shared-testing';
import type { PuniGraphWorkflowEngine } from './contract';
import { PuniWorkflowRefused } from './failures';
import { createWorkflowRunLocator } from './run-locator.feature';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A locator over a fresh directory, its engine answering `graph-run` for any run it is asked. */
function open() {
  const root = mkdtempSync(join(tmpdir(), 'puni-run-locator-'));
  roots.push(root);
  const asked: string[] = [];
  const engine: Pick<PuniGraphWorkflowEngine, 'workflowOf'> = {
    workflowOf: (_env, state) => {
      asked.push(state);
      return Promise.resolve('graph-run');
    },
  };
  const locator = createWorkflowRunLocator({
    graphWorkflowEngine: engine,
    fileSystem: createHostFileSystem(),
  });
  return { root, asked, locator, env: testEnv(root) };
}

const refusal = (pattern: RegExp) => (caught: unknown) =>
  caught instanceof PuniWorkflowRefused && pattern.test(caught.message);

describe('[p20] finding the workflow of a run from its state file', () => {
  test('a run store goes to the LangGraph engine', async () => {
    const { root, asked, locator, env } = open();
    writeFileSync(join(root, 'run.sqlite'), 'SQLite format 3\0rest of the file');

    expect(await locator.workflowOf(env, 'run.sqlite')).toBe('graph-run');
    expect(asked).toEqual(['run.sqlite']);
  });

  test("a run of puni's earlier engine is refused by name, and so is a missing file", () => {
    const { root, asked, locator, env } = open();
    writeFileSync(join(root, 'run.json'), '{"version":2,"runId":"r"}');

    throws(
      () => locator.workflowOf(env, 'run.json'),
      refusal(/run\.json is not a run store: it holds a run of puni's earlier workflow engine/u),
    );
    throws(
      () => locator.workflowOf(env, 'gone.sqlite'),
      refusal(/there is no run at .*gone\.sqlite; start one with workflow run/u),
    );
    expect(asked).toEqual([]);
  });
});
