import {
  defectCall,
  defectToolUnstarted,
  type PuniServiceTable,
  serviceOf,
} from '@puni-monorepo/shared-service';
import type { PuniDashCiCommandSignatures, PuniTreeVersions } from './contract';

export function createCiServices({
  ciTreeVersions,
}: {
  readonly ciTreeVersions: PuniTreeVersions;
}): PuniServiceTable<PuniDashCiCommandSignatures> {
  return {
    'dash ci version': serviceOf('dash ci version', (root) => {
      const read = ciTreeVersions.versionOfTree(root);
      if ('unstarted' in read) return defectToolUnstarted('git', read.unstarted);
      if ('failure' in read) return defectCall(read.failure);
      return { version: read.version };
    }),
  };
}
