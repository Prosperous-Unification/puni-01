import { join } from 'node:path';
import { describeCause } from '@puni-monorepo/shared-failures';
import type { FileSystem, WorkflowModules } from '@puni-monorepo/shared-ports';
import {
  readGraphWorkflow,
  readWorkflowHeading,
  WorkflowRefused,
} from '@puni-monorepo/shared-workflow';
import type { RepositoryWorkflowFiles } from './contract';

/** Where a system-state repository declares its own workflows. */
const workflowsDirectory = 'puni-workflows';

/** What the repository workflows need of the host. */
export interface RepositoryWorkflowFilesRequirements {
  readonly fileSystem: FileSystem;
  readonly workflowModules: WorkflowModules;
}

/**
 * The {@link RepositoryWorkflowFiles} on the host's file system: each heading read from its
 * module's source by `workflowModules`, and the module run only when its workflow is loaded.
 */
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
        const path = join(directory, name);
        let declared: unknown;
        try {
          declared = workflowModules.declared(path);
        } catch (cause) {
          return refuse(name, `cannot be read: ${describeCause(cause)}`);
        }
        const read = readWorkflowHeading(declared);
        if ('problem' in read) return refuse(name, read.problem);
        const { heading } = read;
        return {
          heading,
          load: () => {
            let value: unknown;
            try {
              value = workflowModules.load(path);
            } catch (cause) {
              return refuse(name, `cannot be loaded: ${describeCause(cause)}`);
            }
            const loaded = readGraphWorkflow(value);
            if ('problem' in loaded) return refuse(name, loaded.problem);
            if (loaded.workflow.name !== heading.name) {
              return refuse(
                name,
                `runs as the workflow ${loaded.workflow.name}, but its source declares ${heading.name}`,
              );
            }
            return loaded.workflow;
          },
        };
      });
    },
  };
}
