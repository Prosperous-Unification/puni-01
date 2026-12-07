import { repositoryScope } from '@puni-monorepo/shared-checkout';
import { describeCause } from '@puni-monorepo/shared-failures';
import { readWorkflowHeading } from '@puni-monorepo/shared-workflow';
import type { PuniRuleBreach, PuniRepositoryRule, PuniRuleReading } from '../finding';

/** Where a system-state repository declares its own workflows. */
const workflowsDirectory = 'puni-workflows/';

/** The breaches of the workflows `files` declares, each module's text read by `workflowDeclarations`. */
function judgeWorkflows({ files, workflowDeclarations }: PuniRuleReading): PuniRuleBreach[] {
  if (workflowDeclarations === undefined) return [];
  return files
    .listVisible(repositoryScope)
    .filter((path) => path.startsWith(workflowsDirectory))
    .flatMap((path): PuniRuleBreach[] => {
      if (!path.endsWith('.ts')) {
        return [{ path, message: 'is not a workflow module: puni-workflows holds .ts files only' }];
      }
      let value: unknown;
      try {
        value = workflowDeclarations.read(files.readText(path));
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
 * workflow starts. Judged on the working tree only.
 */
export const requireValidWorkflows: PuniRepositoryRule = {
  id: 'workflows.valid',
  since: 5,
  remedy:
    'make each file of puni-workflows a .ts module exporting a workflow by default, as wiki/how-to/add-a-workflow.md says',
  judge: judgeWorkflows,
};
