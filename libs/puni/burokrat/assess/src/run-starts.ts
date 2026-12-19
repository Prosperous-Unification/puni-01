import type {
  PuniConflictingRun,
  PuniRunStartClaim,
  PuniRunStartSource,
  PuniRunsStarted,
  PuniStartedRun,
  PuniUsagePeriod,
} from './contract';
import { countByWorkflow } from './delivery-links';
import { isInPeriod, readInstant } from './period';

/**
 * A line a leaf's `cited` result carries for each run it started:
 * `Puni-Run-Started: <run id> <workflow> <started at>`, the start an ISO instant in UTC. Filed in a
 * build report, it makes a run countable on a machine that never held its run store.
 */
const runStartedLine =
  /^Puni-Run-Started: (\S+) (\S+) (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z)\s*$/gmu;

/** The runs `cited` names as started, in order. */
export function readRunStartedLines(
  cited: string,
): readonly { readonly run: string; readonly workflow: string; readonly startedAt: string }[] {
  return [...cited.matchAll(runStartedLine)].flatMap(([, run, workflow, startedAt]) =>
    run === undefined || workflow === undefined || startedAt === undefined
      ? []
      : [{ run, workflow, startedAt }],
  );
}

/** Orders sources the same however they were read. */
function sourceKey(source: PuniRunStartSource): string {
  if (source.kind === 'run-store') return `0\0${source.path}`;
  if (source.kind === 'record-run-link') return `1\0${source.record}`;
  return `2\0${source.record}\0${source.leaf}`;
}

const byRun = (left: { readonly run: string }, right: { readonly run: string }) =>
  left.run.localeCompare(right.run);

/**
 * Each run once, from every claim its sources make. A run whose claims agree on its workflow and
 * start is counted where it started in `period`; one whose claims disagree is listed conflicting,
 * with each claim, where any claim starts in `period`, and counted under no workflow.
 */
export function gatherRunsStarted(
  claims: readonly (PuniRunStartClaim & { readonly run: string })[],
  period: PuniUsagePeriod,
  stores: readonly string[],
): PuniRunsStarted {
  const grouped = new Map<string, Map<string, PuniRunStartClaim>>();
  for (const { run, ...claim } of claims) {
    const held = grouped.get(run) ?? new Map<string, PuniRunStartClaim>();
    held.set(sourceKey(claim.source), claim);
    grouped.set(run, held);
  }
  const runs: PuniStartedRun[] = [];
  const conflicting: PuniConflictingRun[] = [];
  for (const [run, held] of grouped) {
    const sorted = [...held.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([, claim]) => claim);
    const [first] = sorted;
    if (first === undefined) continue;
    const isStartedInPeriod = (claim: PuniRunStartClaim) =>
      isInPeriod(readInstant(claim.startedAt), period);
    const isAgreed = sorted.every(
      (claim) =>
        claim.workflow === first.workflow &&
        readInstant(claim.startedAt) === readInstant(first.startedAt),
    );
    if (!isAgreed) {
      if (sorted.some(isStartedInPeriod)) conflicting.push({ run, claims: sorted });
      continue;
    }
    if (!isStartedInPeriod(first)) continue;
    runs.push({
      run,
      workflow: first.workflow,
      startedAt: new Date(readInstant(first.startedAt)).toISOString(),
      sources: sorted.map(({ source }) => source),
    });
  }
  runs.sort(byRun);
  conflicting.sort(byRun);
  return { runs, workflows: countByWorkflow(runs), conflicting, stores: [...stores] };
}
