import { posix } from 'node:path';
import { parseFrontMatter, type RepositoryRegistryResource } from '@puni-monorepo/shared-checkout';
import { judgePlanAcceptance } from '@puni-monorepo/shared-plan';
import type { Clock } from '@puni-monorepo/shared-ports';
import {
  judgePlanDocument,
  listSuperseded,
  nameRecord,
  type PlanDraft,
  readRecordBody,
  readRecordData,
  recordDataSchemas,
  type RecordsCatalog,
  type RemoteRecords,
} from '@puni-monorepo/shared-records';
import { defectCall, refuseCall } from '@puni-monorepo/shared-service';
import type { FiledPlans } from './contract';
import { judgeFiled } from './draft-checks';

/** What reading filed plans needs from its host. */
export interface FiledPlansRequirements {
  readonly checkoutRegistry: RepositoryRegistryResource;
  readonly recordsCatalog: RecordsCatalog;
  readonly remoteRecords: RemoteRecords;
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
  if (problems.length > 0) return blame(`cannot be exported: ${problems.join('; ')}`);
  const problem = judgePlanAcceptance(document);
  return problem === undefined ? document.plan : blame(`was not accepted as it is: ${problem}`);
}

/** The fields of the front matter of `text`; none where it cannot be read. */
function fieldsOf(text: string) {
  const frontMatter = parseFrontMatter(text);
  return 'fields' in frontMatter ? frontMatter.fields : [];
}

/** The record that supersedes the one at `path`, as the front matter of either of `records` says. */
function supersederOf(
  path: string,
  records: readonly { readonly path: string; readonly text: string }[],
): string | undefined {
  for (const record of records) {
    for (const { key, value } of fieldsOf(record.text)) {
      if (key === 'superseded-by' && record.path === path)
        return nameRecord(posix.normalize(value));
      const isNewer =
        key === 'supersedes' &&
        listSuperseded(value).some((named) => nameRecord(posix.normalize(named)) === path);
      if (isNewer) return record.path;
    }
  }
  return undefined;
}

/** The {@link FiledPlans} of the records remote of the pair found from a directory. */
export function createFiledPlans({
  checkoutRegistry,
  recordsCatalog,
  remoteRecords,
  clock,
}: FiledPlansRequirements): FiledPlans {
  return {
    read(root, path) {
      const found = checkoutRegistry.locate(root);
      const repository = checkoutRegistry.resolve(found, 'system-records');
      return remoteRecords.read(repository.root, (files) => {
        const records = recordsCatalog.list(files);
        const name = nameRecord(posix.normalize(path));
        const record = records.find((file) => file.name === name);
        if (record?.kind !== 'plan') {
          return refuseCall(`${path} is not a plan on the records remote`);
        }
        const texts = records.map((file) => ({ path: file.name, text: files.readText(file.path) }));
        const newer = supersederOf(name, texts);
        if (newer !== undefined) {
          return refuseCall(`${path} is superseded by ${newer}; export a plan that is current`);
        }
        return { plan: readAccepted(path, files.readText(record.path)), readAt: clock.now() };
      });
    },
  };
}
