import { join } from 'node:path';
import { describeCause } from '@puni-monorepo/shared-failures';
import type { FileSystem, WorkflowModules } from '@puni-monorepo/shared-ports';
import { readWorkflowDefinition, WorkflowRefused } from '@puni-monorepo/shared-workflow';
import type { RepositoryWorkflowFiles } from './contract';

/** Where a system-state repository declares its own workflows. */
const workflowsDirectory = 'puni-workflows';

/** What the repository workflows need of the host. */
export interface RepositoryWorkflowFilesRequirements {
  readonly fileSystem: FileSystem;
  readonly workflowModules: WorkflowModules;
}

/** The {@link RepositoryWorkflowFiles} on the host's file system, loaded by `workflowModules`. */
export function createRepositoryWorkflowFiles({
  fileSystem,
  workflowModules,
}: RepositoryWorkflowFilesRequirements): RepositoryWorkflowFiles {
  const refuse = (path: string, problem: string): never => {
    throw new WorkflowRefused({ details: { reason: `${workflowsDirectory}/${path} ${problem}` } });
  };
  return {
    load(root) {
      const directory = join(root, workflowsDirectory);
      if (!fileSystem.exists(directory)) return [];
      return fileSystem.list(directory).map(({ name }) => {
        if (!name.endsWith('.ts'))
          return refuse(name, 'is not a workflow module: puni-workflows holds .ts files only');
        let value: unknown;
        try {
          value = workflowModules.load(join(directory, name));
        } catch (cause) {
          return refuse(name, `cannot be loaded: ${describeCause(cause)}`);
        }
        const read = readWorkflowDefinition(value);
        return 'problem' in read ? refuse(name, read.problem) : read.definition;
      });
    },
  };
}
