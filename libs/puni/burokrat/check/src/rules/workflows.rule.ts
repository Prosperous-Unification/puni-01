import { join } from 'node:path';
import { repositoryScope } from '@puni-monorepo/shared-checkout';
import { describeCause } from '@puni-monorepo/shared-failures';
import { readGraphWorkflow } from '@puni-monorepo/shared-workflow';
import type { Breach, Rule, RuleReading } from '../finding';

/** Where a system-state repository declares its own workflows. */
const workflowsDirectory = 'puni-workflows/';

/** The breaches of the workflows `files` declares, each module loaded through `workflowModules`. */
function judgeWorkflows({ files, workflowModules }: RuleReading): Breach[] {
  if (workflowModules === undefined) return [];
  return files
    .listVisible(repositoryScope)
    .filter((path) => path.startsWith(workflowsDirectory))
    .flatMap((path): Breach[] => {
      if (!path.endsWith('.ts')) {
        return [{ path, message: 'is not a workflow module: puni-workflows holds .ts files only' }];
      }
      let value: unknown;
      try {
        value = workflowModules.load(join(files.root, path));
      } catch (cause) {
        return [{ path, message: `cannot be loaded: ${describeCause(cause)}` }];
      }
      const read = readGraphWorkflow(value);
      return 'problem' in read ? [{ path, message: read.problem }] : [];
    });
}

/**
 * Every file of `puni-workflows/` is a TypeScript module whose default export is a workflow on
 * LangGraph puni can read: its name, description and inputs, and a `build` making a `StateGraph`
 * of nodes made by puni's task factories, as `readGraphWorkflow` judges it. Judged on the working
 * tree only, where the modules can be loaded.
 */
export const requireValidWorkflows: Rule = {
  id: 'workflows.valid',
  since: 5,
  remedy:
    'make each file of puni-workflows a .ts module exporting a workflow by default, as wiki/how-to/add-a-workflow.md says',
  judge: judgeWorkflows,
};
