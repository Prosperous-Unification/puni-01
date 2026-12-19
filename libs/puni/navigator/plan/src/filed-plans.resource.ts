import { posix } from 'node:path';
import {
  parseFrontMatter,
  type PuniRepositoryRegistryResource,
} from '@puni-monorepo/shared-checkout';
import { digestOfDraft } from '@puni-monorepo/shared-drafting';
import { judgeForm2, judgeForm2Acceptance, mergeAuthorityOf } from '@puni-monorepo/shared-plan';
import { pinnedPlanSettings } from '@puni-monorepo/shared-planning';
import { percentOfShare } from '@puni-monorepo/shared-points';
import type { PuniClock } from '@puni-monorepo/shared-ports';
import {
  inPercent,
  judgePlanForm2,
  listSuperseded,
  recordNameOf,
  referToRecord,
  recordPlaceOf,
  readRecordBody,
  readRecordData,
  recordDataSchemas,
  type PuniPlanForm2,
  type PuniRecordsCatalog,
  type PuniRemoteRecords,
} from '@puni-monorepo/shared-records';
import { defectCall, refuseCall } from '@puni-monorepo/shared-service';
import type { PuniFiledForm2, PuniFiledPlansResource } from './contract';
import type { PuniExportedPlan } from './wbs-plan';

export interface PuniFiledPlansRequirements {
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
  readonly recordsCatalog: PuniRecordsCatalog;
  readonly remoteRecords: PuniRemoteRecords;
  readonly clock: PuniClock;
}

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

function readAccepted(path: string, text: string): PuniExportedPlan {
  const blame = (problem: string) =>
    defectCall(`${path} ${problem}; fix: correct the record, in the records repository`);
  const body = readRecordBody(text);
  if (body === undefined) return blame('has front matter that cannot be read');
  const held = readRecordData('plan', body, recordDataSchemas);
  if (held.kind === 'invalid') return blame(held.problems.join('; '));
  if (held.kind === 'none') return refuseCall(`${path} holds no data to export`);
  return readAcceptedForm2(path, held.document);
}

function readForm2(path: string, text: string): PuniFiledForm2 {
  const blame = (problem: string) =>
    defectCall(`${path} ${problem}; fix: correct the record, in the records repository`);
  const body = readRecordBody(text);
  if (body === undefined) return blame('has front matter that cannot be read');
  const held = readRecordData('plan', body, recordDataSchemas);
  if (held.kind === 'invalid') return blame(held.problems.join('; '));
  if (held.kind === 'none') return refuseCall(`${path} is no plan of form 2`);
  const judged = judgePlanForm2(held.document);
  if ('problem' in judged) return blame(`is invalid: ${judged.problem}`);
  const { plan, points, outcome } = judged.document;
  return plan === undefined
    ? refuseCall(`${path} is ${outcome} and holds no plan`)
    : { plan, points };
}

function fieldsOf(text: string) {
  const frontMatter = parseFrontMatter(text);
  return 'fields' in frontMatter ? frontMatter.fields : [];
}

function supersedersOf(
  path: string,
  records: readonly { readonly path: string; readonly text: string }[],
): ReadonlySet<string> {
  const successors = new Set<string>();
  for (const record of records) {
    for (const { key, value } of fieldsOf(record.text)) {
      if (key === 'superseded-by' && record.path === path)
        successors.add(recordNameOf(posix.normalize(value)));
      const isNewer =
        key === 'supersedes' &&
        listSuperseded(value).some((named) => recordNameOf(posix.normalize(named)) === path);
      if (isNewer) successors.add(record.path);
    }
  }
  return successors;
}

type Accepted = Extract<PuniPlanForm2, { outcome: 'accepted' }>;

// The title, merge permission, lineage and verification can change during adoption.
function carriedWorkDigest(document: Accepted, inherited: number) {
  const { record, workItems, ...plan } = document.plan;
  return digestOfDraft({
    ...plan,
    record: { ...record, title: undefined },
    mayMerge: undefined,
    dispositions: plan.dispositions.slice(0, inherited),
    workItems: workItems.map((work) => ({
      ...work,
      estimates: work.estimates.map((estimate) => ({
        ...estimate,
        confidence:
          document.schema === 'puni.plan/6' && estimate.confidence !== undefined
            ? percentOfShare(estimate.confidence)
            : estimate.confidence,
      })),
    })),
    points: inPercent(document).points.map((point) => ({
      ...point,
      status: undefined,
      verification: undefined,
    })),
    size: document.size,
  });
}

function filedDocument(text: string) {
  const held = readRecordData('plan', readRecordBody(text) ?? '', recordDataSchemas);
  if (held.kind !== 'document') return undefined;
  const judged = judgePlanForm2(held.document);
  return 'document' in judged ? judged.document : undefined;
}

function matchesAdoption(
  document: PuniPlanForm2,
  request: string,
  text: string,
  preceding: string,
) {
  if (document.schema !== 'puni.plan/9' || document.outcome !== 'accepted') return false;
  const { plan, deliveryTarget, settings } = document;
  const prior = filedDocument(preceding);
  if (prior?.outcome !== 'accepted' || judgeForm2Acceptance(prior) || !plan.mayMerge) return false;
  const inherited = prior.plan.dispositions.length;
  if (
    carriedWorkDigest(prior, inherited) !== carriedWorkDigest(document, inherited) ||
    digestOfDraft(document.rounds.slice(0, prior.rounds.length)) !== digestOfDraft(prior.rounds)
  )
    return false;
  const [ref] = document.replaces;
  const carried = plan.dispositions
    .slice(inherited)
    .map(({ from, outcome, items }) => ({ from, outcome, items }));
  const expected = prior.plan.workItems.map(({ number }) => ({
    from: { ref, workItem: number },
    outcome: 'became',
    items: [number],
  }));
  if (digestOfDraft(carried) !== digestOfDraft(expected)) return false;
  const authority = mergeAuthorityOf(prior);
  if ('problem' in authority) return false;
  const scoped = mergeAuthorityOf({
    schema: document.schema,
    settings,
    rounds: [],
    size: document.size,
    plan,
    deliveryTarget,
  });
  if (
    'problem' in scoped ||
    !scoped.mayMerge ||
    (prior.schema === 'puni.plan/9' &&
      digestOfDraft(prior.deliveryTarget) !== digestOfDraft(deliveryTarget))
  )
    return false;
  if (!authority.mayMerge && authority.source !== 'owner fallback') {
    const release = document.mergeDecision;
    if (
      release?.by !== 'puni' ||
      !document.rounds.slice(prior.rounds.length).some(({ id }) => id === release.round)
    )
      return false;
  }
  const title = fieldsOf(text).find(({ key }) => key === 'title');
  if (title?.value !== plan.record.title) return false;
  const pin = pinnedPlanSettings(settings).settings;
  if (!pin) return false;
  return [undefined, document.size].some(
    (size) =>
      digestOfDraft({
        goal: plan.goal,
        size,
        deliveryTarget,
        settings: { values: pin.values, strictnessSettings: pin.strictnessSettings },
      }) === request,
  );
}

/** Reads current plans. An adoption retry qualifies its predecessor with the record and request
 * digests. Recovery checks reciprocal links, carried work, decision rounds, any required new
 * release and the request's target and settings. A path after the digests disambiguates titles. */
export function createFiledPlans({
  checkoutRegistry,
  recordsCatalog,
  remoteRecords,
  clock,
}: PuniFiledPlansRequirements): PuniFiledPlansResource {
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
      const qualified = /^(.*)#([0-9a-f]{64})(?:@([0-9a-f]{64})(?:@(.+))?)?$/u.exec(path);
      const selected = qualified?.[1] ?? path;
      const name = recordNameOf(posix.normalize(selected));
      const record = records.find((file) => file.name === name);
      if (record?.kind !== 'plan') {
        return refuseCall(`${path} is not a plan on the records remote`);
      }
      if (
        qualified &&
        (selected !== record.path ||
          recordPlaceOf(selected)?.status !== '020-confirmed' ||
          referToRecord(name, files.readText(selected)).digest !== qualified[2])
      )
        return refuseCall(selected + ' changed or is no longer confirmed');
      const texts = records.map((file) => ({ path: file.name, text: files.readText(file.path) }));
      const [newer, competing] = supersedersOf(name, texts);
      const request = qualified?.[3];
      if (request && newer === undefined) return refuseCall(selected + ' has no successor');
      if (qualified && competing) return refuseCall(selected + ' has competing successors');
      if (qualified && request && newer !== undefined) {
        const next = records.find((file) => file.name === newer && file.kind === 'plan');
        const preceding = files.readText(selected);
        const older = fieldsOf(preceding);
        if (
          next &&
          (qualified[4] === undefined || next.path === qualified[4]) &&
          older.some(
            ({ key, value }) => key === 'superseded-by' && recordNameOf(value) === newer,
          ) &&
          supersedersOf(newer, texts).size === 0
        ) {
          const text = files.readText(next.path);
          const linksPredecessor = fieldsOf(text).some(
            ({ key, value }) => key === 'supersedes' && recordNameOf(value) === name,
          );
          const document = filedDocument(text);
          if (
            linksPredecessor &&
            document?.outcome === 'accepted' &&
            document.replaces.length === 1 &&
            document.replaces[0]?.path === name &&
            document.replaces[0].digest === qualified[2] &&
            matchesAdoption(document, request, text, preceding)
          )
            return use(text);
        }
        return refuseCall(selected + ' has no current reciprocal successor for that digest');
      }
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
