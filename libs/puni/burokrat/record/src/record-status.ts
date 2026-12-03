import {
  type CheckoutFilesResource,
  explainDefect,
  type RepositoryRegistryResource,
} from '@puni-monorepo/shared-checkout';
import { authorOf, type RecordsCatalog, refusesRecord } from '@puni-monorepo/shared-records';
import { defectCall, refuseCall, type Services } from '@puni-monorepo/shared-service';
import type { RecordLeaves } from './contract';

/** What giving a record a status needs from its host. */
export interface RecordStatusRequirements {
  readonly checkoutRegistry: RepositoryRegistryResource;
  readonly checkoutFiles: CheckoutFilesResource;
  readonly recordsCatalog: RecordsCatalog;
}

/**
 * `record status`: gives a record of the records repository found from the call's workspace root a status,
 * as `RecordsCatalog.changeStatus` says. One that cannot have it is refused; a registry or checkout
 * that cannot be found is a defect.
 */
export function recordStatus({
  checkoutRegistry,
  checkoutFiles,
  recordsCatalog,
}: RecordStatusRequirements): Services<RecordLeaves>['burokrat record status'] {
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
          if (refusesRecord(caught)) return refuseCall(caught.message, caught);
          const reason = explainDefect(caught);
          if (reason === undefined) throw caught;
          return defectCall(reason, caught);
        }
      }),
  };
}
