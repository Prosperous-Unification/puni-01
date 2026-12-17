import { percentText, type PuniPercent } from '@puni-monorepo/shared-points';
import type { PuniCheckoutFiles } from '@puni-monorepo/shared-checkout';
import {
  readFiledReview,
  finalReviewKind,
  PuniReviewRecordInvalid,
  type PuniRemoteRecords,
  type PuniRecordsCatalog,
  type PuniFiledReviewRecord,
  type PuniPlanForm2,
} from '@puni-monorepo/shared-records';

type PuniBuiltPlan = Extract<PuniPlanForm2, { plan: unknown }>;
type PuniFinalReviewTemplate = NonNullable<PuniBuiltPlan['plan']['finalReview']>;

export const finalReviewBar: PuniPercent = 70;

interface BuildReviewRequest {
  readonly identity: string;
  readonly maxRuns: number;
  readonly instruction: string;
  readonly profiles?: { readonly profile: string; readonly prove?: string | undefined } | undefined;
}

function shellWord(value: string) {
  return /^[a-zA-Z0-9_./@=-]+$/u.test(value) ? value : "'" + value.replaceAll("'", "'\"'\"'") + "'";
}

/** A pinned build asks for a proving code review on this commit. Its settings and accepted plan
 * identify the instruction and the journal. The discovery limit bounds finding rounds only.
 * The command carries the build's proving profile mapping when one is available. The scorer
 * selected for leaf work grants no proof or merge authority. A digest-only journal uses the
 * template's own discovery limit.
 * Proof replay and the fixed impact bar apply in both cases. */
export function finalReviewRun(
  document: PuniBuiltPlan,
  template: PuniFinalReviewTemplate,
  revision: string,
  request?: BuildReviewRequest,
): string {
  const by = `${template.id}@${template.version}`;
  const escaped = (text: string) => text.replace(/["`$\\]/gu, '\\$&');
  const title = escaped(document.plan.record.title);
  const instruction =
    request?.instruction ?? `Review what the build of ${document.plan.record.title} delivered.`;
  return [
    `In a checkout at ${revision}, run`,
    `puni workflow run review --state STATE --input template=${shellWord(by)} --input subject=${revision}`,
    `--input instruction="${escaped(instruction)}"`,
    ...(request === undefined
      ? ['--input journal=JOURNAL']
      : [
          `--input build-settings=${request.identity}`,
          `--input runs=${String(request.maxRuns)}`,
          `--input journal=JOURNAL-${request.identity}`,
          `--profile ${shellWord(request.profiles?.profile ?? 'PROFILE')} --profile-for prove=${shellWord(request.profiles?.prove ?? 'PROVING_PROFILE')}`,
        ]),
    `--input title="Final review of ${title}" --input topics=build,review`,
    `--input summary="The final review of the build of ${title}."`,
    'until it is done, then next',
  ].join(' ');
}

/** Takes a review with or without the bug-proofs line, so build reports completed before reviews proved bugs still pass the records check. */
export function judgeFinalReview(
  document: PuniBuiltPlan,
  revision: string,
  { commit, review }: PuniFiledReviewRecord,
): string | undefined {
  const wanted = document.plan.finalReview;
  if (wanted === undefined) return 'the plan names no template for its final review';
  const { template } = review;
  if (template?.id !== wanted.id || template.version !== wanted.version) {
    const by = template === undefined ? 'no template' : `${template.id}@${template.version}`;
    return `it reviews by ${by}, not by ${wanted.id}@${wanted.version}`;
  }
  if (review.run?.workflow !== 'review') return 'no review run filed it';
  if (review.snapshot !== undefined) return 'it reviews a working tree, not a commit';
  if (commit !== revision) return `it reviews ${commit ?? 'no commit'}, not ${revision}`;
  const blocking = review.findings.filter(({ impact }) => impact >= finalReviewBar);
  if (blocking.length > 0) {
    const named = blocking.map(
      ({ id, title, impact }) => `${id} ${title} (${percentText(impact)})`,
    );
    return `it holds findings at impact ${percentText(finalReviewBar)} or more: ${named.join('; ')}`;
  }
  return undefined;
}

interface ReviewSources {
  readonly root: string;
  readonly template: PuniFinalReviewTemplate;
  readonly files: PuniCheckoutFiles;
  readonly remoteRecords: PuniRemoteRecords;
  readonly recordsCatalog: PuniRecordsCatalog;
}

type BuildReview =
  | { revision: string; missing: string }
  | { revision: string; record: string; problem: string | undefined };

/** Judge a cited review for publication, or locate the newest proving review of the requested
 * configuration for an active build. Published records take precedence over local filings. */
export function judgeProvingFinalReview(
  document: PuniBuiltPlan,
  revision: string,
  filed: PuniFiledReviewRecord,
  request?: BuildReviewRequest,
): string | undefined;
export function judgeProvingFinalReview(
  document: PuniBuiltPlan,
  revision: string,
  sources: ReviewSources,
  request?: BuildReviewRequest,
): BuildReview;
export function judgeProvingFinalReview(
  document: PuniBuiltPlan,
  revision: string,
  source: PuniFiledReviewRecord | ReviewSources,
  request?: BuildReviewRequest,
): BuildReview | string | undefined {
  const wanted = document.plan.finalReview;
  if ('review' in source) {
    if (wanted === undefined) return judgeFinalReview(document, revision, source);
    if (source.review.bugProofs === undefined)
      return `it is not a proving review: it carries no bug-proofs line, so no bug it claims was run. ${finalReviewRun(document, wanted, revision, request)}`;
    if (!matchesBuildRequest(source, revision, request))
      return 'its subject, instruction or discovery limit differs from the pinned build request';
    return judgeFinalReview(document, revision, source);
  }
  const { template, recordsCatalog, remoteRecords, files, root } = source;
  const latest = (checkout: PuniCheckoutFiles) => {
    const records = recordsCatalog
      .list(checkout)
      .filter(({ kind }) => kind === finalReviewKind)
      .flatMap(({ path }) => {
        try {
          const filed = readFiledReview(checkout.readText(path));
          return filed.commit === revision &&
            filed.review.template?.id === template.id &&
            filed.review.template.version === template.version &&
            matchesBuildRequest(filed, revision, request)
            ? [{ path, filed }]
            : [];
        } catch (cause) {
          if (cause instanceof PuniReviewRecordInvalid) return [];
          throw cause;
        }
      })
      .sort(
        (a, b) =>
          (a.filed.createdAt ?? '').localeCompare(b.filed.createdAt ?? '') ||
          a.path.localeCompare(b.path),
      );
    return records.findLast(({ filed }) => filed.review.bugProofs !== undefined) ?? records.at(-1);
  };
  const last = remoteRecords.read(root, latest) ?? latest(files);
  return last === undefined
    ? {
        revision,
        missing: `no final review of ${revision} by ${template.id}@${template.version} is filed. ${finalReviewRun(document, template, revision, request)}`,
      }
    : {
        revision,
        record: last.path,
        problem: judgeProvingFinalReview(document, revision, last.filed, request),
      };
}

function matchesBuildRequest(
  { review }: PuniFiledReviewRecord,
  revision: string,
  request?: BuildReviewRequest,
): boolean {
  return (
    request === undefined ||
    (review.subject === revision &&
      review.instruction === request.instruction &&
      review.maxRuns === request.maxRuns)
  );
}
