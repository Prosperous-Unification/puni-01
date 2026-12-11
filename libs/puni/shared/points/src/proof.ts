import { type } from 'arktype';
import { type PuniWorkflowPoint, type PuniWorkflowPointCandidate, rankedPoints } from './point';

/** A file a test needs, with its full content, so a resumed run replays exactly what was sent. */
interface PuniTestFile {
  readonly path: string;
  readonly content: string;
}

/** What running a test at a source showed; only the prove task writes it. */
export interface PuniProofRun {
  readonly commit: string;
  /** The digest of a working-tree review's captured snapshot; absent for a commit review. */
  readonly snapshot?: string | undefined;
  /** `failed-as-claimed`: the named case failed with a message that holds the test's `expect`. */
  readonly outcome: 'failed-as-claimed' | 'failed-otherwise' | 'passed' | 'broken';
  readonly why: string;
}

/** One test that claims a bug: the named case fails, with `expect` in its message, while the bug is there. */
export interface PuniProofTest {
  /** As `file > title`; the file is one of {@link PuniProofTest.files}. */
  readonly name: string;
  readonly files: readonly [PuniTestFile, ...PuniTestFile[]];
  /** Never blank, for every failure message holds the empty string. */
  readonly expect: string;
  readonly run?: PuniProofRun | undefined;
}

/** Why a bug cannot be proven by a test: it lies in documentation or in infrastructure. */
interface PuniUnprovable {
  readonly reason: 'documentation' | 'infrastructure';
  readonly why: string;
}

/**
 * The proof a point carries: the tests that claim it, or the named reasons no test can. It holds
 * one side, never both and never neither, and that side is never empty. Whether it proves the point
 * is derived by {@link proofStanding}, never stored.
 */
export type PuniPointProof =
  | { readonly tests: readonly [PuniProofTest, ...PuniProofTest[]] }
  | { readonly unprovable: readonly [PuniUnprovable, ...PuniUnprovable[]] };

const text = 'string > 0';

const testFile = type({ '+': 'reject', path: text, content: 'string' });

const proofTest = type({
  '+': 'reject',
  name: text,
  files: [testFile, '...', testFile.array()],
  expect: /\S/u,
  'run?': type({
    '+': 'reject',
    commit: text,
    'snapshot?': type(text).or('undefined'),
    outcome: "'failed-as-claimed' | 'failed-otherwise' | 'passed' | 'broken'",
    why: text,
  }).or('undefined'),
});

const unprovable = type({
  '+': 'reject',
  reason: "'documentation' | 'infrastructure'",
  why: text,
});

/** The one shape of {@link PuniPointProof}, which a record or a reply that carries a proof reads it with. */
export const pointProofSchema = type({
  '+': 'reject',
  tests: [proofTest, '...', proofTest.array()],
}).or({ '+': 'reject', unprovable: [unprovable, '...', unprovable.array()] });

const finderTest = proofTest.omit('run');

// pointProofSchema as a finder sends it: two optional sides, for some agents can be held to no
// union, and tests that carry no `run`, which only the prove task writes.
export const finderProofSchema = type({
  '+': 'reject',
  'tests?': [finderTest, '...', finderTest.array()],
  'unprovable?': [unprovable, '...', unprovable.array()],
});

/** In a code review every bug carries a proof, tests or why none can but never both, and no other kind of point carries one. */
export function proofEligibilityProblem({
  kind,
  title,
  proof,
}: Pick<PuniWorkflowPointCandidate, 'kind' | 'title'> & {
  readonly proof?: object | undefined;
}): string | undefined {
  if (kind !== 'bug') {
    return proof === undefined
      ? undefined
      : `"${title}" is of the kind ${kind} and carries a proof, which only a bug carries`;
  }
  if (proof === undefined) {
    return `"${title}" is a bug and carries no proof; give the tests that fail while it is there, or why no test can`;
  }
  if ('tests' in proof === 'unprovable' in proof) {
    const given = 'tests' in proof ? 'both tests and' : 'neither tests nor';
    return `"${title}" gives ${given} reasons no test can prove it; give exactly one`;
  }
  return undefined;
}

/**
 * `none`: the point carries no proof. `unproven`: no test failed as claimed and some did not pass,
 * one broken, failed otherwise or not yet run among them, or the point names only unprovable reasons.
 */
export type PuniProofStanding = 'proven' | 'refuted' | 'unproven' | 'none';

/** Proven when any test failed as claimed; else refuted only when every test passed. */
export function proofStanding({
  proof,
}: {
  readonly proof?: PuniPointProof | undefined;
}): PuniProofStanding {
  if (proof === undefined) return 'none';
  if (!('tests' in proof)) return 'unproven';
  const outcomes = proof.tests.map(({ run }) => run?.outcome);
  if (outcomes.includes('failed-as-claimed')) return 'proven';
  return outcomes.every((outcome) => outcome === 'passed') ? 'refuted' : 'unproven';
}

// Proven claims first, then points no proof concerns, then claims no run proved, then refuted ones.
const standingRanks: Readonly<Record<PuniProofStanding, number>> = {
  proven: 0,
  none: 1,
  unproven: 2,
  refuted: 3,
};

export function compareProofStanding(
  left: { readonly proof?: PuniPointProof | undefined },
  right: { readonly proof?: PuniPointProof | undefined },
): number {
  return standingRanks[proofStanding(left)] - standingRanks[proofStanding(right)];
}

/** By {@link proofStanding}: proven, no proof, unproven, refuted; within a standing as {@link rankedPoints} ranks. */
export function rankedProvenPoints(
  points: readonly PuniWorkflowPoint[],
): readonly PuniWorkflowPoint[] {
  // A stable sort keeps the order rankedPoints gives within each standing.
  return rankedPoints(points).toSorted(compareProofStanding);
}

export interface PuniBugProofCounts {
  readonly proven: number;
  readonly refuted: number;
  readonly unproven: number;
}

export function bugProofCountsOf(
  points: readonly { readonly proof?: PuniPointProof | undefined }[],
): PuniBugProofCounts {
  const counted = (standing: PuniProofStanding) =>
    points.filter((point) => proofStanding(point) === standing).length;
  return { proven: counted('proven'), refuted: counted('refuted'), unproven: counted('unproven') };
}

const outcomeTexts: Readonly<Record<PuniProofRun['outcome'], string>> = {
  'failed-as-claimed': 'failed as claimed',
  'failed-otherwise': 'failed otherwise',
  passed: 'passed',
  broken: 'broke',
};

function testText({ name, run }: PuniProofTest): string {
  if (run === undefined) return `${name} not yet run`;
  const { outcome, commit, snapshot } = run;
  const source = snapshot === undefined ? commit : `${commit} with snapshot ${snapshot}`;
  return `${name} ${outcomeTexts[outcome]} at ${source}`;
}

/**
 * The one text of a proof: its {@link proofStanding}, then each test's outcome and source, or
 * `not yet run`, or each reason no test can prove the point.
 */
export function proofText({ proof }: { readonly proof: PuniPointProof }): string {
  const parts =
    'tests' in proof
      ? proof.tests.map(testText)
      : proof.unprovable.map(({ reason, why }) => `no test, as it lies in ${reason}: ${why}`);
  return `${proofStanding({ proof })}: ${parts.join('; ')}`;
}
