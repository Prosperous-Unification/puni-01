import {
  isRecord,
  type PuniCheckoutFilesResource,
  recordPlaceOf,
} from '@puni-monorepo/shared-checkout';
import type { PuniGit } from '@puni-monorepo/shared-ports';
import {
  isBuildReport,
  type PuniRecordsCatalog,
  PuniReviewRecordInvalid,
  readFiledReview,
  readRecordBody,
  readRecordData,
  recordDataSchemas,
} from '@puni-monorepo/shared-records';
import type {
  PuniDeliveriesResource,
  PuniDeliveringRepository,
  PuniDelivery,
  PuniDeliveryLink,
} from './contract';
import {
  countDeliveries,
  indexReportedCommits,
  labelUnlinked,
  linkToNamedRuns,
  type PuniNamedRun,
  type PuniReportedCommits,
} from './delivery-links';
import {
  PuniDeliveriesUnreadable,
  PuniDeliveringClonePartial,
  PuniDeliveringCloneShallow,
  PuniFetchedMainMissing,
} from './failures';
import { isInPeriod } from './period';

export interface PuniDeliveriesRequirements {
  readonly git: PuniGit;
  readonly checkoutFiles: PuniCheckoutFilesResource;
  readonly recordsCatalog: PuniRecordsCatalog;
}

/** The run a record's data block or filed review names; a record that does not read names none. */
function readRunLink(path: string, text: string): Omit<PuniNamedRun, 'record'> | undefined {
  const kind = recordPlaceOf(path)?.kind;
  if (kind === undefined) return undefined;
  if (kind === 'assessment-review') {
    try {
      const run = readFiledReview(text).review.run;
      return run === undefined ? undefined : { run: run.id, workflow: run.workflow };
    } catch (cause) {
      if (cause instanceof PuniReviewRecordInvalid) return undefined;
      throw cause;
    }
  }
  const body = readRecordBody(text);
  const held = body === undefined ? undefined : readRecordData(kind, body, recordDataSchemas);
  const run: unknown =
    held?.kind === 'document' && isRecord(held.document) ? held.document['run'] : undefined;
  if (!isRecord(run)) return undefined;
  const { id, workflow } = run;
  return typeof id === 'string' && typeof workflow === 'string' ? { run: id, workflow } : undefined;
}

/** The fetched state of a repository's `main`; never local `main`, which may hold what no one fetched. */
const fetchedMain = 'refs/remotes/origin/main';

/**
 * Every first-parent commit of each fetched `origin/main` is a delivery. A build report filed in the
 * records the records tip holds links it when it lists the commit, or failing that a commit the
 * merge's second parent brings in; a records commit is linked else by the run links of the records
 * it adds or changes. Both checkouts must be full clones with complete history: a cut history can
 * hide an in-period delivery behind a parent dated earlier, and a partial clone would fetch on read.
 */
export function createDeliveries({
  git,
  checkoutFiles,
  recordsCatalog,
}: PuniDeliveriesRequirements): PuniDeliveriesResource {
  const unreadable = (root: string, reason: string) =>
    new PuniDeliveriesUnreadable({ details: { root, reason } });
  const requireCompleteClone = ({ kind, root }: PuniDeliveringRepository): void => {
    const shallow = git.isShallowRepository(root);
    if ('failure' in shallow) throw unreadable(root, shallow.failure);
    if (shallow.isShallow) throw new PuniDeliveringCloneShallow({ details: { kind, root } });
    const partial = git.isPartialClone(root);
    if ('failure' in partial) throw unreadable(root, partial.failure);
    if (partial.isPartial) throw new PuniDeliveringClonePartial({ details: { kind, root } });
  };
  const history = (root: string, revisions: string, ancestry: 'all' | 'first-parent') => {
    const listed = git.listCommitHistory(root, revisions, ancestry);
    if ('failure' in listed) throw unreadable(root, listed.failure);
    return listed.commits;
  };
  /** The first parents of `origin/main` as fetched, the tip first, read once for the report. */
  const readFetchedMain = ({ kind, root }: PuniDeliveringRepository) => {
    const listed = git.listCommitHistory(root, fetchedMain, 'first-parent');
    const failure = (reason: string) =>
      new PuniFetchedMainMissing({ details: { kind, root, ref: fetchedMain, reason } });
    if ('failure' in listed) throw failure(listed.failure);
    const [tip] = listed.commits;
    if (tip === undefined) throw failure('it lists no commit');
    return { tip: tip.hash, commits: listed.commits };
  };
  const listFiledReports = (root: string, tip: string): readonly PuniReportedCommits[] => {
    const files = checkoutFiles.openCommitted(root, 'system-records', tip);
    return recordsCatalog.list(files).flatMap(({ kind, path }): PuniReportedCommits[] => {
      if (kind !== 'assessment') return [];
      const body = readRecordBody(files.readText(path));
      const held = body === undefined ? undefined : readRecordData(kind, body, recordDataSchemas);
      if (held?.kind !== 'document' || !isBuildReport(held.document)) return [];
      const { run, leaves } = held.document;
      const commits = leaves.flatMap((leaf) => leaf.commits ?? []);
      return [{ run: run.id, workflow: run.workflow, record: path, commits }];
    });
  };
  const listRecordRuns = (root: string, commit: string): readonly PuniNamedRun[] => {
    const changed = git.listCommitPaths(root, commit);
    if ('failure' in changed) throw unreadable(root, changed.failure);
    return changed.paths.flatMap((path): PuniNamedRun[] => {
      if (recordPlaceOf(path) === undefined) return [];
      const read = git.readCommittedText(root, commit, path);
      if ('failure' in read) throw unreadable(root, read.failure);
      if (!('text' in read)) return [];
      const named = readRunLink(path, read.text);
      return named === undefined ? [] : [{ ...named, record: path }];
    });
  };
  return {
    list(state, records, period) {
      requireCompleteClone(state);
      requireCompleteClone(records);
      const fetched = { state: readFetchedMain(state), records: readFetchedMain(records) };
      const reportsListing = indexReportedCommits(
        listFiledReports(records.root, fetched.records.tip),
      );
      const deliver = (
        { root, repository }: PuniDeliveringRepository,
        commits: ReturnType<typeof history>,
        linkFromRecords: (commit: string) => PuniDeliveryLink | undefined,
      ): readonly PuniDelivery[] =>
        commits
          .filter(({ committedAt }) => isInPeriod(committedAt.getTime(), period))
          .reverse()
          .map(({ hash, parents, committedAt, message }) => {
            const subject = message.split('\n', 1)[0] ?? '';
            const [first, second] = parents;
            const brought = () =>
              first === undefined || second === undefined
                ? []
                : history(root, `${first}..${second}`, 'all').flatMap((commit) =>
                    reportsListing(commit.hash),
                  );
            const link =
              linkToNamedRuns(reportsListing(hash), 'report-lists-commit') ??
              linkToNamedRuns(brought(), 'report-lists-brought-commit') ??
              linkFromRecords(hash) ??
              labelUnlinked(subject);
            return {
              repository,
              commit: hash,
              parents,
              committedAt: committedAt.toISOString(),
              subject,
              link,
            };
          });
      const stateRows = deliver(state, fetched.state.commits, () => undefined);
      const recordsRows = deliver(records, fetched.records.commits, (commit) =>
        linkToNamedRuns(listRecordRuns(records.root, commit), 'record-run-link'),
      );
      return {
        counts: [
          countDeliveries(state.repository, fetched.state.tip, stateRows),
          countDeliveries(records.repository, fetched.records.tip, recordsRows),
        ],
        rows: [...stateRows, ...recordsRows],
      };
    },
  };
}
