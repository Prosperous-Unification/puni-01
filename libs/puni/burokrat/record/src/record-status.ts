import {
  type PuniCheckoutFilesResource,
  explainDefect,
  type PuniRepositoryRegistryResource,
} from '@puni-monorepo/shared-checkout';
import { authorOf, type PuniRecordsCatalog, isRecordRefusal } from '@puni-monorepo/shared-records';
import { defectCall, refuseCall, type PuniServiceTable } from '@puni-monorepo/shared-service';
import type { PuniRecordCommandSignatures } from './contract';

export interface PuniRecordStatusRequirements {
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
  readonly checkoutFiles: PuniCheckoutFilesResource;
  readonly recordsCatalog: PuniRecordsCatalog;
}

export function createRecordStatusService({
  checkoutRegistry,
  checkoutFiles,
  recordsCatalog,
}: PuniRecordStatusRequirements): PuniServiceTable<PuniRecordCommandSignatures>['burokrat record status'] {
  return {
    name: 'burokrat record status',
    run: ({ input, env }) =>
      Promise.resolve().then(() => {
        try {
          const found = checkoutRegistry.locate(env.workspace.root);
          const records = checkoutRegistry.resolve(found, 'system-records');
          const files = checkoutFiles.open(records.root, records.type);
          const change = { ...input, author: authorOf(env) };
          return { output: recordsCatalog.changeStatus(files, change) };
        } catch (caught) {
          if (isRecordRefusal(caught)) return refuseCall(caught.message, caught);
          const reason = explainDefect(caught);
          if (reason === undefined) throw caught;
          return defectCall(reason, caught);
        }
      }),
  };
}
