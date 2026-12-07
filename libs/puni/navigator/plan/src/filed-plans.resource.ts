import { posix } from 'node:path';
import {
  isRecord,
  parseFrontMatter,
  type PuniRepositoryRegistryResource,
} from '@puni-monorepo/shared-checkout';
import {
  judgeFiled,
  judgeForm2,
  judgeForm2Acceptance,
  judgePlanAcceptance,
} from '@puni-monorepo/shared-plan';
import type { PuniClock } from '@puni-monorepo/shared-ports';
import {
  judgePlanDocument,
  judgePlanForm2,
  listSuperseded,
  nameRecord,
  readRecordBody,
  readRecordData,
  recordDataSchemas,
  type PuniRecordsCatalog,
  type PuniRemoteRecords,
  isPlanForm2Schema,
} from '@puni-monorepo/shared-records';
import { defectCall, refuseCall } from '@puni-monorepo/shared-service';
import type { PuniFiledForm2, PuniFiledPlansResource } from './contract';
import type { PuniExportedPlan } from './wbs-plan';

/** What reading filed plans needs from its host. */
export interface PuniFiledPlansRequirements {
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
  readonly recordsCatalog: PuniRecordsCatalog;
  readonly remoteRecords: PuniRemoteRecords;
  readonly clock: PuniClock;
}

/** The work of the plan of form 2 at `path` whose data is `value`. */
function readAcceptedForm2(path: string, value: unknown): PuniExportedPlan {
  const judged = judgePlanForm2(value);
  if ('problem' in judged) return defectCall(`${path} is invalid: ${judged.problem}`);
  const { document } = judged;
  if (document.outcome !== 'accepted') {
    return refuseCall(`${path} is ${document.outcome}; only an accepted plan is exported`);
  }
  const problems = judgeForm2(document, Infinity).map(({ reason }) => reason);
  if (problems.length > 0) return defectCall(`${path} cannot be exported: ${problems.join('; ')}`);
  const problem = judgeForm2Acceptance(document);
  return problem === undefined
    ? document.plan
    : defectCall(`${path} was not accepted as it is: ${problem}`);
}

/** The work in the data of the plan at `path` holding `text`. */
function readAccepted(path: string, text: string): PuniExportedPlan {
  const blame = (problem: string) =>
    defectCall(`${path} ${problem}; fix: correct the record, in the records repository`);
  const body = readRecordBody(text);
  if (body === undefined) return blame('has front matter that cannot be read');
  const held = readRecordData('plan', body, recordDataSchemas);
  if (held.kind === 'invalid') return blame(held.problems.join('; '));
  if (held.kind === 'none') return refuseCall(`${path} holds no data to export`);
  if (isRecord(held.document) && isPlanForm2Schema(held.document['schema'])) {
    return readAcceptedForm2(path, held.document);
  }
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

/** The plan of form 2 at `path` holding `text`, with its work, whatever its outcome. */
function readForm2(path: string, text: string): PuniFiledForm2 {
  const blame = (problem: string) =>
    defectCall(`${path} ${problem}; fix: correct the record, in the records repository`);
  const body = readRecordBody(text);
  if (body === undefined) return blame('has front matter that cannot be read');
  const held = readRecordData('plan', body, recordDataSchemas);
  if (held.kind === 'invalid') return blame(held.problems.join('; '));
  if (
    held.kind === 'none' ||
    !isRecord(held.document) ||
    !isPlanForm2Schema(held.document['schema'])
  ) {
    return refuseCall(`${path} is no plan of form 2`);
  }
  const judged = judgePlanForm2(held.document);
  if ('problem' in judged) return blame(`is invalid: ${judged.problem}`);
  const { plan, points, outcome } = judged.document;
  return plan === undefined
    ? refuseCall(`${path} is ${outcome} and holds no plan`)
    : { plan, points };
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

/** The {@link PuniFiledPlansResource} of the records remote of the pair found from a directory. */
export function createFiledPlans({
  checkoutRegistry,
  recordsCatalog,
  remoteRecords,
  clock,
}: PuniFiledPlansRequirements): PuniFiledPlansResource {
  /** What `use` makes of the text of the current plan at `path` on the records remote found from `root`. */
  const readCurrent = <Value>(
    root: string,
    path: string,
    use: (text: string) => Value,
    what: string,
  ): Value => {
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
        return refuseCall(`${path} is superseded by ${newer}; ${what} a plan that is current`);
      }
      return use(files.readText(record.path));
    });
  };
  return {
    read: (root, path) =>
      readCurrent(
        root,
        path,
        (text) => ({ plan: readAccepted(path, text), readAt: clock.now() }),
        'export',
      ),
    readForm2: (root, path) => readCurrent(root, path, (text) => readForm2(path, text), 'read'),
  };
}
