import type {
  PuniDelivery,
  PuniDeliveryCount,
  PuniDeliveryEvidence,
  PuniDeliveryLink,
} from './contract';
import { readMergeSubject } from './merge-subject';

/** A run a filed record names, and that record's path in the records repository. */
export interface PuniNamedRun {
  readonly run: string;
  readonly workflow: string;
  readonly record: string;
}

/** A filed build report: its run, and every commit its leaves list. */
export interface PuniReportedCommits extends PuniNamedRun {
  readonly commits: readonly string[];
}

/** The shortest commit a report may list, as its schema allows. */
const shortestCommit = 7;

/** The runs whose filed reports list `hash` in full or by a prefix of it. */
export function indexReportedCommits(
  reports: readonly PuniReportedCommits[],
): (hash: string) => readonly PuniNamedRun[] {
  const byStart = new Map<string, { readonly listed: string; readonly named: PuniNamedRun }[]>();
  for (const { commits, ...named } of reports) {
    for (const commit of commits) {
      const listed = commit.toLowerCase();
      const start = listed.slice(0, shortestCommit);
      byStart.set(start, [...(byStart.get(start) ?? []), { listed, named }]);
    }
  }
  return (hash) =>
    (byStart.get(hash.slice(0, shortestCommit)) ?? [])
      .filter(({ listed }) => hash.startsWith(listed))
      .map(({ named }) => named);
}

/** `undefined` when nothing names a run; ambiguous when the named runs differ. */
export function linkToNamedRuns(
  named: readonly PuniNamedRun[],
  evidence: PuniDeliveryEvidence,
): PuniDeliveryLink | undefined {
  const [first] = named;
  if (first === undefined) return undefined;
  const runs = [...new Set(named.map(({ run }) => run))].sort();
  if (runs.length > 1) return { kind: 'unlinked', reason: 'ambiguous', runs };
  return {
    kind: 'linked',
    run: first.run,
    workflow: first.workflow,
    evidence,
    records: [...new Set(named.map(({ record }) => record))].sort(),
  };
}

const leafBranch = /^puni\/leaves\/([^/]+)\/([^/]+)$/u;

/** A merge of a leaf branch keeps its build key; any other delivery names no run. */
export function labelUnlinked(subject: string): PuniDeliveryLink {
  const [, key, number] = leafBranch.exec(readMergeSubject(subject)?.branch ?? '') ?? [];
  return key === undefined || number === undefined
    ? { kind: 'unlinked', reason: 'no-run-evidence' }
    : { kind: 'unlinked', reason: 'leaf-without-report', leaf: { key, number } };
}

/** Count delivery rows at the fetched tip, crediting each linked row to its workflow. */
export function countDeliveries(
  repository: string,
  tip: string,
  rows: readonly PuniDelivery[],
): PuniDeliveryCount {
  const workflows: Record<string, number> = {};
  let linked = 0;
  for (const { link } of rows) {
    if (link.kind !== 'linked') continue;
    linked += 1;
    workflows[link.workflow] = (workflows[link.workflow] ?? 0) + 1;
  }
  return {
    repository,
    tip,
    delivered: rows.length,
    linked,
    unlinked: rows.length - linked,
    workflows: Object.fromEntries(
      Object.entries(workflows).sort(([left], [right]) => left.localeCompare(right)),
    ),
  };
}
