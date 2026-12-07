import { join } from 'node:path';
import { describeCause } from '@puni-monorepo/shared-failures';
import type { PuniFileSystem, PuniWorkflowModules } from '@puni-monorepo/shared-ports';
import {
  readGraphWorkflow,
  readWorkflowHeading,
  PuniWorkflowRefused,
} from '@puni-monorepo/shared-workflow';
import type { PuniRepositoryWorkflowFilesResource } from './contract';

/** Where a system-state repository declares its own workflows. */
const workflowsDirectory = 'puni-workflows';

/** What the repository workflows need of the host. */
export interface PuniRepositoryWorkflowFilesRequirements {
  readonly fileSystem: PuniFileSystem;
  readonly workflowModules: PuniWorkflowModules;
  /** What a workflow module's text exports by default, read without running it. */
  readonly workflowDeclarations: { read(text: string): unknown };
}

/**
 * The {@link PuniRepositoryWorkflowFilesResource} on the host's file system: each heading read from its
 * module's text by `workflowDeclarations`, and the module run by `workflowModules` only when its
 * workflow is loaded.
 */
export function createRepositoryWorkflowFiles({
  fileSystem,
  workflowModules,
  workflowDeclarations,
}: PuniRepositoryWorkflowFilesRequirements): PuniRepositoryWorkflowFilesResource {
  const refuse = (path: string, problem: string): never => {
    throw new PuniWorkflowRefused({
      details: { reason: `${workflowsDirectory}/${path} ${problem}` },
    });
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
          declared = workflowDeclarations.read(fileSystem.readText(path));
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
