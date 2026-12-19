import {
  isRecord,
  type PuniCheckoutFilesResource,
  recordPlaceOf,
} from '@puni-monorepo/shared-checkout';
import { type PuniGit, readRunTrailers } from '@puni-monorepo/shared-ports';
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
  PuniFiledRuns,
} from './contract';
import {
  countDeliveries,
  indexReportedCommits,
  labelUnlinked,
  linkByTrailer,
  linkToNamedRuns,
  type PuniNamedRun,
  type PuniReportedCommits,
} from './delivery-links';
import { readRunStartedLines } from './run-starts';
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

/** A run link, with the start it names where it names one. */
type PuniRunLink = Omit<PuniNamedRun, 'record'> & { readonly startedAt?: string | undefined };

/** The run a record's data block or filed review names; a record that does not read names none. */
function readRunLink(path: string, text: string): PuniRunLink | undefined {
  const kind = recordPlaceOf(path)?.kind;
  if (kind === undefined) return undefined;
  if (kind === 'assessment-review') {
    try {
      const run = readFiledReview(text).review.run;
      return run === undefined
        ? undefined
        : { run: run.id, workflow: run.workflow, startedAt: run.startedAt };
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
  const { id, workflow, startedAt } = run;
  if (typeof id !== 'string' || typeof workflow !== 'string') return undefined;
  return { run: id, workflow, startedAt: typeof startedAt === 'string' ? startedAt : undefined };
}

/** What the records filed at the records tip say: build reports' commits, run links and starts. */
interface PuniFiledRecords {
  readonly reports: readonly PuniReportedCommits[];
  /** Every run a filed record links or a filed build report cites as started, by run. */
  readonly runs: (run: string) => readonly PuniNamedRun[];
  readonly filed: PuniFiledRuns;
}

/** The fetched state of a repository's `main`; never local `main`, which may hold what no one fetched. */
const fetchedMain = 'refs/remotes/origin/main';

/**
 * Every first-parent commit of each fetched `origin/main` is a delivery. On a records commit a
 * `Puni-Run` trailer decides first, linking only through the records filed at the records tip; a
 * state commit ignores trailers, so a filed build report's delivered SHA keeps linking a state leaf
 * merge whatever run its message names. Else a build report filed there links it when it lists the
 * commit, or failing that a commit the merge's second parent brings in; a records commit is linked
 * else by the run links of the records it adds or changes. Both checkouts must be full clones with
 * complete history: a cut history can hide an in-period delivery behind a parent dated earlier, and
 * a partial clone would fetch on read.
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
  const readFiledRecords = (root: string, tip: string): PuniFiledRecords => {
    const files = checkoutFiles.openCommitted(root, 'system-records', tip);
    const reports: PuniReportedCommits[] = [];
    const named: PuniNamedRun[] = [];
    const starts: PuniFiledRuns['starts'][number][] = [];
    const citations: PuniFiledRuns['citations'][number][] = [];
    const mergedLeaves: PuniFiledRuns['mergedLeaves'][number][] = [];
    for (const { kind, path } of recordsCatalog.list(files)) {
      const text = files.readText(path);
      const link = readRunLink(path, text);
      if (link !== undefined) {
        named.push({ run: link.run, workflow: link.workflow, record: path });
        if (link.startedAt !== undefined) {
          const source = { kind: 'record-run-link', record: path } as const;
          starts.push({
            run: link.run,
            workflow: link.workflow,
            startedAt: link.startedAt,
            source,
          });
        }
      }
      if (kind !== 'assessment') continue;
      const body = readRecordBody(text);
      const held = body === undefined ? undefined : readRecordData(kind, body, recordDataSchemas);
      if (held?.kind !== 'document' || !isBuildReport(held.document)) continue;
      const { run, leaves: built } = held.document;
      const commits = built.flatMap((leaf) => leaf.commits ?? []);
      reports.push({ run: run.id, workflow: run.workflow, record: path, commits });
      for (const leaf of built) {
        if ((leaf.commits ?? []).length > 0)
          mergedLeaves.push({ run: run.id, record: path, leaf: leaf.number });
        for (const started of readRunStartedLines(leaf.cited ?? '')) {
          const source = {
            kind: 'build-report-citation',
            record: path,
            leaf: leaf.number,
          } as const;
          citations.push({ ...started, source });
          named.push({ run: started.run, workflow: started.workflow, record: path });
        }
      }
    }
    const byRun = new Map<string, PuniNamedRun[]>();
    for (const entry of named) byRun.set(entry.run, [...(byRun.get(entry.run) ?? []), entry]);
    return {
      reports,
      runs: (run) => byRun.get(run) ?? [],
      filed: { starts, citations, mergedLeaves },
    };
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
      const filedRecords = readFiledRecords(records.root, fetched.records.tip);
      const reportsListing = indexReportedCommits(filedRecords.reports);
      const deliver = (
        { root, repository }: PuniDeliveringRepository,
        commits: ReturnType<typeof history>,
        {
          linkByPublication,
          linkFromRecords,
        }: {
          readonly linkByPublication: (message: string) => PuniDeliveryLink | undefined;
          readonly linkFromRecords: (commit: string) => PuniDeliveryLink | undefined;
        },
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
              linkByPublication(message) ??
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
      const stateRows = deliver(state, fetched.state.commits, {
        linkByPublication: () => undefined,
        linkFromRecords: () => undefined,
      });
      const recordsRows = deliver(records, fetched.records.commits, {
        linkByPublication: (message) => linkByTrailer(readRunTrailers(message), filedRecords.runs),
        linkFromRecords: (commit) =>
          linkToNamedRuns(listRecordRuns(records.root, commit), 'record-run-link'),
      });
      return {
        counts: [
          countDeliveries(state.repository, fetched.state.tip, stateRows),
          countDeliveries(records.repository, fetched.records.tip, recordsRows),
        ],
        rows: [...stateRows, ...recordsRows],
        filed: filedRecords.filed,
      };
    },
  };
}
