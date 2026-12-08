import { expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { removeScratchDirectoriesAfterAll } from '@puni-monorepo/shared-testing';
import { StateGraph, workflowAuthoring } from '@puni-monorepo/shared-workflow';
import { createPuniContainer } from './composition';
import * as packageWorkflow from './package-workflow';

const scratchDirectories = removeScratchDirectoriesAfterAll();

test('[p20] @puni-01/puni/workflow exports the values puni serves to the workflow modules it loads', () => {
  expect(Object.keys(packageWorkflow).sort()).toEqual(Object.keys(workflowAuthoring).sort());
  for (const name of Object.keys(packageWorkflow)) {
    expect(Reflect.get(packageWorkflow, name) === Reflect.get(workflowAuthoring, name)).toBe(true);
  }
});

test("[p20] once puni's container exists, a module anywhere gets puni's own LangGraph from @puni-01/puni/workflow", async () => {
  const directory = scratchDirectories.createDirectory('puni-authoring-');
  const module = join(directory, 'graph.ts');
  writeFileSync(module, "export { StateGraph as default } from '@puni-01/puni/workflow';\n");

  await createPuniContainer().close();
  const loaded: unknown = import.meta.require(module);

  expect(
    typeof loaded === 'object' && loaded !== null && Reflect.get(loaded, 'default') === StateGraph,
  ).toBe(true);
});
