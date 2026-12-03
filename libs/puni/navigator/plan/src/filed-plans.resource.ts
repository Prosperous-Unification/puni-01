import type {
  CheckoutFilesResource,
  RepositoryRegistryResource,
} from '@puni-monorepo/shared-checkout';
import type { Clock } from '@puni-monorepo/shared-ports';
import {
  judgePlanDocument,
  type PlanDraft,
  readRecordBody,
  readRecordData,
  recordDataSchemas,
  type RecordsCatalog,
} from '@puni-monorepo/shared-records';
import { defectCall, refuseCall } from '@puni-monorepo/shared-service';
import type { FiledPlans } from './contract';
import { judgeFiled } from './draft-checks';

/** What reading filed plans needs from its host. */
export interface FiledPlansRequirements {
  readonly checkoutRegistry: RepositoryRegistryResource;
  readonly checkoutFiles: CheckoutFilesResource;
  readonly recordsCatalog: RecordsCatalog;
  readonly clock: Clock;
}

/** The draft in the data of the plan at `path` holding `text`. */
function readAccepted(path: string, text: string): PlanDraft {
  const blame = (problem: string) =>
    defectCall(`${path} ${problem}; fix: correct the record, in the records repository`);
  const body = readRecordBody(text);
  if (body === undefined) return blame('has front matter that cannot be read');
  const held = readRecordData('plan', body, recordDataSchemas);
  if (held.kind === 'invalid') return blame(held.problems.join('; '));
  if (held.kind === 'none') return refuseCall(`${path} holds no data to export`);
  const judged = judgePlanDocument(held.document);
  if ('problem' in judged) return blame(`is invalid: ${judged.problem}`);
  const { document } = judged;
  if (document.outcome !== 'accepted') {
    return refuseCall(`${path} is ${document.outcome}; only an accepted plan is exported`);
  }
  const problems = judgeFiled(document.plan).map(({ reason }) => reason);
  return problems.length === 0
    ? document.plan
    : blame(`cannot be exported: ${problems.join('; ')}`);
}

/** The {@link FiledPlans} of the records repository of the pair found from a directory. */
export function createFiledPlans({
  checkoutRegistry,
  checkoutFiles,
  recordsCatalog,
  clock,
}: FiledPlansRequirements): FiledPlans {
  return {
    read(root, path) {
      const found = checkoutRegistry.locate(root);
      const repository = checkoutRegistry.resolve(found, 'system-records');
      const files = checkoutFiles.open(repository.root, repository.type);
      const record = recordsCatalog.list(files).find((file) => file.path === path);
      if (record?.kind !== 'plan') {
        return refuseCall(`${path} is not a plan in the records repository`);
      }
      return { plan: readAccepted(path, files.readText(path)), readAt: clock.now() };
    },
  };
}
