import type {
  PuniAgentHarness,
  PuniDeliveries,
  PuniDeliveriesReading,
  PuniHookFiring,
  PuniHookFirings,
  PuniLeafJournalReading,
  PuniLeafOutcomes,
  PuniRunsDelivered,
  PuniRunsStarted,
  PuniStoredRun,
  PuniUsagePeriod,
} from './contract';
import { countRunsDelivered } from './delivery-links';
import { gatherRunsStarted } from './run-starts';

const harnesses: readonly PuniAgentHarness[] = ['claude-code', 'codex'];

/** The workflow whose runs keep a leaf journal. */
const buildWorkflow = 'build';

/** Each harness's route hook firings by root, or `not-observed` where its logs record none. */
function groupHookFirings(firings: readonly PuniHookFiring[]): readonly PuniHookFirings[] {
  return harnesses.map((harness): PuniHookFirings => {
    const roots = firings
      .filter((firing) => firing.harness === harness)
      .map(({ root, firings: count }) => ({ root, firings: count }));
    return roots.length === 0
      ? { harness, kind: 'not-observed' }
      : { harness, kind: 'observed', roots };
  });
}

/** Leaves merged by runs that delivered, and what the journals of the period's builds say. */
function observeLeafOutcomes(
  reading: PuniDeliveriesReading,
  started: PuniRunsStarted,
  delivered: PuniRunsDelivered,
  stored: readonly PuniStoredRun[],
  readJournal: (path: string) => PuniLeafJournalReading | undefined,
): PuniLeafOutcomes {
  const delivering = new Set(delivered.runs.map(({ run }) => run));
  const merged = new Set(
    reading.filed.mergedLeaves
      .filter(({ run }) => delivering.has(run))
      .map(({ run, leaf }) => `${run}\0${leaf}`),
  );
  let refusedAttempts = 0;
  let stoppedLeaves = 0;
  const indeterminateRefusals: { readonly run: string; readonly leaf: string }[] = [];
  const journals: { readonly run: string; readonly path: string }[] = [];
  const absentJournals: string[] = [];
  for (const { run, workflow } of started.runs) {
    if (workflow !== buildWorkflow) continue;
    const paths = [
      ...new Set(
        stored.flatMap(({ run: id, leafJournal }) =>
          id === run && leafJournal !== undefined ? [leafJournal] : [],
        ),
      ),
    ].sort();
    const read = paths.flatMap((path) => {
      const journal = readJournal(path);
      return journal === undefined ? [] : [{ path, journal }];
    });
    const [first] = read;
    if (first === undefined) {
      absentJournals.push(run);
      continue;
    }
    journals.push({ run, path: first.path });
    refusedAttempts += first.journal.refusedAttempts;
    stoppedLeaves += first.journal.stoppedLeaves;
    for (const leaf of first.journal.indeterminateLeaves) indeterminateRefusals.push({ run, leaf });
  }
  return {
    merged: { count: merged.size, source: 'filed-build-reports' },
    refusedAttempts: { count: refusedAttempts, source: 'leaf-journals' },
    stoppedLeaves: { count: stoppedLeaves, source: 'leaf-journals' },
    indeterminateRefusals,
    journals,
    absentJournals,
  };
}

/**
 * The delivery section: hook firings, runs started and runs that delivered, counted apart, with the
 * leaf outcomes observed. Runs started are read from the run stores given, the run links of filed
 * records and the `Puni-Run-Started` lines of filed build reports, and from no other place.
 */
export function trackDeliveries({
  reading,
  stored,
  stores,
  hookFirings,
  period,
  readJournal,
}: {
  readonly reading: PuniDeliveriesReading;
  readonly stored: readonly PuniStoredRun[];
  readonly stores: readonly string[];
  readonly hookFirings: readonly PuniHookFiring[];
  readonly period: PuniUsagePeriod;
  readonly readJournal: (path: string) => PuniLeafJournalReading | undefined;
}): PuniDeliveries {
  const runsStarted = gatherRunsStarted(
    [
      ...stored.map(({ run, workflow, startedAt, store }) => ({
        ...{ run, workflow, startedAt },
        source: { kind: 'run-store', path: store } as const,
      })),
      ...reading.filed.starts,
      ...reading.filed.citations,
    ],
    period,
    stores,
  );
  const runsDelivered = countRunsDelivered(reading.rows);
  return {
    counts: reading.counts,
    rows: reading.rows,
    hookFirings: groupHookFirings(hookFirings),
    runsStarted,
    runsDelivered,
    leafOutcomes: observeLeafOutcomes(reading, runsStarted, runsDelivered, stored, readJournal),
  };
}
