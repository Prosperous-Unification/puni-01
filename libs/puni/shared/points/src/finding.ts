import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';
import {
  needsEvidence,
  pointOptionsProblem,
  type PuniWorkflowPoint,
  type PuniWorkflowPointCandidate,
} from './point';
import type { PuniPointProof, PuniProofTest } from './proof';
import type { mergeReplySchema } from './replies';

function candidateProblem(
  candidate: PuniWorkflowPointCandidate,
  criteria: readonly string[],
): string | undefined {
  const { kind, title } = candidate;
  if (title.trim() === '') return 'a candidate has a blank title';
  if (new Set(candidate.criteria).size !== candidate.criteria.length) {
    return `"${title}" repeats a criterion`;
  }
  if (candidate.evidence.some((cited) => cited.trim() === '')) {
    return `"${title}" has blank evidence`;
  }
  const unknown = candidate.criteria.find((id) => !criteria.includes(id));
  if (unknown !== undefined) return `"${title}" names the unknown criterion ${unknown}`;
  if (candidate.criteria.length === 0) return `"${title}" names no criterion`;
  if (needsEvidence[kind] && candidate.evidence.length === 0) {
    return `"${title}" is of the kind ${kind} and cites no evidence`;
  }
  const problem = pointOptionsProblem(candidate);
  return problem === undefined ? undefined : `"${title}" ${problem}`;
}

export function judgeCandidates(
  candidates: readonly PuniWorkflowPointCandidate[],
  criteria: readonly string[],
): PuniValueOrProblem<readonly PuniWorkflowPointCandidate[]> {
  const problem = candidates
    .map((candidate) => candidateProblem(candidate, criteria))
    .find((found) => found !== undefined);
  return problem === undefined ? { value: candidates } : { problem };
}

/** Past the highest `f-<n>` held, so the id of a point a run dropped is never given again. */
export function nextPointId(points: readonly Pick<PuniWorkflowPoint, 'id'>[], offset = 0): string {
  const numbers = points.map(({ id }) => Number(/^f-(\d+)$/u.exec(id)?.[1] ?? 0));
  return `f-${String(Math.max(0, ...numbers) + offset + 1)}`;
}

export function pointsWith(
  points: readonly PuniWorkflowPoint[],
  candidates: readonly PuniWorkflowPointCandidate[],
): readonly PuniWorkflowPoint[] {
  return [
    ...points,
    ...candidates.map((candidate, index) => ({ ...candidate, id: nextPointId(points, index) })),
  ];
}

const union = (left: readonly string[], right: readonly string[]) => [
  ...new Set([...left, ...right]),
];

function distinctUnion<Member>(
  [first, ...rest]: readonly [Member, ...Member[]],
  more: readonly Member[],
  key: (member: Member) => string,
): readonly [Member, ...Member[]] {
  const kept = new Map([[key(first), first]]);
  for (const member of [...rest, ...more]) {
    if (!kept.has(key(member))) kept.set(key(member), member);
  }
  return [first, ...[...kept.values()].slice(1)];
}

const nameAndFilesByPath = ({ name, files }: PuniProofTest) =>
  JSON.stringify([
    name,
    files
      .map(({ path, content }) => [path, content])
      .toSorted(([left = ''], [right = '']) => (left < right ? -1 : 1)),
  ]);

const reasonKey = ({ reason, why }: { readonly reason: string; readonly why: string }) =>
  JSON.stringify([reason, why]);

function mergedProof(
  known: PuniPointProof | undefined,
  candidate: PuniPointProof | undefined,
): PuniPointProof | undefined {
  if (known === undefined || candidate === undefined) return known ?? candidate;
  if ('tests' in known) {
    return {
      tests: distinctUnion(
        known.tests,
        'tests' in candidate ? candidate.tests : [],
        nameAndFilesByPath,
      ),
    };
  }
  if ('tests' in candidate) return candidate;
  return { unprovable: distinctUnion(known.unprovable, candidate.unprovable, reasonKey) };
}

interface PuniMergeOptions {
  readonly bugSurvives?: boolean | undefined;
}

/** Adds each candidate as a point or merges it into the one it repeats, which keeps its id, title, kind and options, gains the union of criteria and evidence and every test told apart by name and files in any order, and drops reasons once it holds a test; with `bugSurvives` (code reviews only) a bug merged into a non-bug makes it a bug with that bug's options, so finding order cannot skip a bug's replay. */
export function mergedCandidates(
  pool: readonly PuniWorkflowPoint[],
  candidates: readonly PuniWorkflowPointCandidate[],
  duplicates: (typeof mergeReplySchema.infer)['duplicates'],
  { bugSurvives = false }: PuniMergeOptions = {},
): PuniValueOrProblem<readonly PuniWorkflowPoint[]> {
  const places = new Set<number>();
  for (const { candidate, point, earlier } of duplicates) {
    const name = `duplicate ${String(candidate)}`;
    if (candidate < 1 || candidate > candidates.length || places.has(candidate)) {
      return { problem: `${name} is not the place of one candidate` };
    }
    places.add(candidate);
    if ((point === undefined) === (earlier === undefined)) {
      return { problem: `${name} must name exactly one of point and earlier` };
    }
    if (point !== undefined && !pool.some(({ id }) => id === point)) {
      return { problem: `${name} names the unknown point ${point}` };
    }
    if (earlier !== undefined && (earlier < 1 || earlier >= candidate)) {
      return { problem: `${name} must name an earlier candidate` };
    }
  }
  const points = [...pool];
  const placed: string[] = [];
  for (const [index, candidate] of candidates.entries()) {
    const duplicate = duplicates.find((entry) => entry.candidate === index + 1);
    const target =
      duplicate === undefined
        ? undefined
        : (duplicate.point ?? placed[(duplicate.earlier ?? 0) - 1]);
    const at = points.findIndex(({ id }) => id === target);
    const known = points[at];
    if (known === undefined) {
      const id = nextPointId(points);
      points.push({ ...candidate, id });
      placed.push(id);
    } else {
      const proof = mergedProof(known.proof, candidate.proof);
      const bugTakesOver = bugSurvives && candidate.kind === 'bug' && known.kind !== 'bug';
      points[at] = {
        ...known,
        ...(bugTakesOver ? { kind: candidate.kind, options: candidate.options } : {}),
        criteria: union(known.criteria, candidate.criteria),
        evidence: union(known.evidence, candidate.evidence),
        ...(proof === undefined ? {} : { proof }),
      };
      placed.push(known.id);
    }
  }
  return { value: points };
}

export function discoveryIsOver(added: readonly number[], maxRuns: number): boolean {
  return (added.length > 1 && added.at(-1) === 0) || added.length >= maxRuns;
}
