import type { WorkflowModules } from '@puni-monorepo/shared-ports';

/**
 * The {@link WorkflowModules} of this runtime: Bun loads a TypeScript module synchronously, and
 * caches it, so a module is loaded once per process.
 */
export function createWorkflowModules(): WorkflowModules {
  return {
    load(path) {
      const loaded: unknown = import.meta.require(path);
      return typeof loaded === 'object' && loaded !== null && 'default' in loaded
        ? loaded.default
        : undefined;
    },
  };
}
