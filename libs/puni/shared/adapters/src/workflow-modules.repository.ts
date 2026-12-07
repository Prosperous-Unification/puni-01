import type { PuniWorkflowModules } from '@puni-monorepo/shared-ports';

export function createWorkflowModules(): PuniWorkflowModules {
  return {
    load(path) {
      const loaded: unknown = import.meta.require(path);
      return typeof loaded === 'object' && loaded !== null && 'default' in loaded
        ? loaded.default
        : undefined;
    },
  };
}
