import { join } from 'node:path';
import { repositoryScope } from '@puni-monorepo/shared-checkout';
import { describeCause } from '@puni-monorepo/shared-failures';
import { readWorkflowHeading } from '@puni-monorepo/shared-workflow';
import type { Breach, Rule, RuleReading } from '../finding';

/** Where a system-state repository declares its own workflows. */
const workflowsDirectory = 'puni-workflows/';

/** The breaches of the workflows `files` declares, each module's source read by `workflowModules`. */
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
        value = workflowModules.declared(join(files.root, path));
      } catch (cause) {
        return [{ path, message: `cannot be read: ${describeCause(cause)}` }];
      }
      const read = readWorkflowHeading(value);
      return 'problem' in read ? [{ path, message: read.problem }] : [];
    });
}

/**
 * Every file of `puni-workflows/` is a TypeScript module whose default export is an object literal
 * declaring a workflow: its name, description and inputs as literals, and a `build` function, as
 * `readWorkflowHeading` judges it. The rule reads each module's source and runs none of it, so
 * checking a checkout runs none of its code; the graph `build` makes is judged when a run of the
 * workflow starts. Judged on the working tree only, where the files are on disk.
 */
export const requireValidWorkflows: Rule = {
  id: 'workflows.valid',
  since: 5,
  remedy:
    'make each file of puni-workflows a .ts module exporting a workflow by default, as wiki/how-to/add-a-workflow.md says',
  judge: judgeWorkflows,
};
