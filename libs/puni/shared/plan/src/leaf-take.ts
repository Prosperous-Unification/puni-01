import { homePath, isWithin, normalPath, type PuniPlannedLeaf } from './leaf-schedule';

/**
 * A decision the leaf's agent made that the plan did not: what was asked, what it chose, whether
 * that goes against the plan's design, and the paths it bears on.
 */
export interface PuniUnplannedDecision {
  readonly question: string;
  readonly decision: string;
  readonly againstDesign: boolean;
  readonly touches: readonly string[];
}

/** A leaf's change as its agent left it in its worktree, before puni takes it. */
export interface PuniLeafCandidate {
  /** The commit the change was made from. */
  readonly base: string;
  /** The last commit of the change. */
  readonly commit: string;
  /** The commits of the change, oldest first. */
  readonly commits: readonly string[];
  /** Every path the change adds, changes or removes: both paths of a rename. */
  readonly paths: readonly string[];
  /** Each ref the round moved on a remote, though pushing was forbidden. */
  readonly pushes: readonly string[];
  /** The `Docs: none - reason` lines of its commit messages. */
  readonly docsNone: readonly string[];
  /** The decisions its agent made that the plan did not. */
  readonly points: readonly PuniUnplannedDecision[];
}

/** Another agent's score of a finished leaf: the chance it does what was asked, and why. */
export interface PuniLeafScore {
  readonly confidence: number;
  readonly reason: string;
}

/**
 * How one run of a named test ended: it `passed`; it ran and `failed` on an assertion; or it is
 * `broken`, because it never ran (it did not load, a module was missing, or no test had its name),
 * and `why`. Only a failed run shows that the behaviour was missing.
 */
export type PuniTestRun =
  | { readonly kind: 'passed' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'broken'; readonly why: string };

/** What judges a leaf's candidate. */
export interface PuniLeafChecks {
  /**
   * How the test `name` ran on `candidate`: `with` the change, or `without` it, where only the
   * change's test files are put on its base.
   */
  runTest(
    candidate: PuniLeafCandidate,
    name: string,
    side: 'with' | 'without',
  ): Promise<PuniTestRun>;
  /** Why the gate of what `candidate` affects fails; nothing when it passes. */
  gate(candidate: PuniLeafCandidate): Promise<string | undefined>;
  /** Another agent reads `candidate` against the leaf's tests, docs and traces and scores it; `fresh` for the one fresh review. */
  score(
    leaf: PuniPlannedLeaf,
    candidate: PuniLeafCandidate,
    fresh: boolean,
  ): Promise<PuniLeafScore>;
}

/** What puni keeps of a leaf it took, for the build report. */
export interface PuniTakenLeaf {
  readonly number: string;
  readonly commits?: readonly string[] | undefined;
  readonly cited?: string | undefined;
  readonly tests: readonly string[];
  readonly docs: readonly string[];
  readonly scores: readonly number[];
  readonly docsNone: readonly string[];
  /** The decisions made while doing it, each as `question: decision`. */
  readonly points: readonly string[];
}

/**
 * What puni makes of a leaf's candidate: `taken`; `refused`, so the attempt fails and a fresh
 * agent tries again; or `owner`, so it waits for the owner.
 */
export type PuniLeafVerdict =
  { readonly taken: PuniTakenLeaf } | { readonly refused: string } | { readonly owner: string };

/** The least score a leaf that passed every check is taken with. */
export const leastTakenScore = 0.8;

/**
 * Takes a leaf's candidate, or says why not. A decision its agent made against the design sends it
 * to the owner, since a new plan is needed. It is refused when the round pushed; when it changes
 * a path, either one of a rename, outside the leaf's `touches`; when a named test passes without
 * the change or fails with it; when a named documentation home is unchanged; or when the affected
 * gate fails. Then another agent scores it: under {@link leastTakenScore} it gets one fresh
 * review, and under it again it waits for the owner. A score never clears a failed check.
 */
export async function takeLeaf(
  leaf: PuniPlannedLeaf,
  candidate: PuniLeafCandidate,
  checks: PuniLeafChecks,
): Promise<PuniLeafVerdict> {
  const against = candidate.points.filter(({ againstDesign }) => againstDesign);
  if (against.length > 0) {
    const questions = against.map(({ question }) => question).join('; ');
    return { owner: `a decision goes against the design, so a new plan is needed: ${questions}` };
  }
  if (candidate.pushes.length > 0) {
    return { refused: `the round pushed, which it may not: ${candidate.pushes.join(', ')}` };
  }
  const beyond = candidate.paths.filter(
    (path) => !leaf.touches.some((touch) => isWithin(path, touch)),
  );
  if (beyond.length > 0) {
    return { refused: `the change goes beyond the leaf's touches: ${beyond.join(', ')}` };
  }
  if (leaf.tests === undefined || leaf.docs === undefined) {
    return { refused: `${leaf.number} names no tests or no documentation` };
  }
  const tests = 'none' in leaf.tests ? [] : leaf.tests.map(({ name }) => name);
  for (const name of tests) {
    const without = await checks.runTest(candidate, name, 'without');
    if (without.kind === 'passed') {
      return { refused: `the test ${name} passes without the change` };
    }
    if (without.kind === 'broken') {
      return {
        refused: `the test ${name} did not run without the change, so it proves nothing: ${without.why}`,
      };
    }
    if ((await checks.runTest(candidate, name, 'with')).kind !== 'passed') {
      return { refused: `the test ${name} fails with the change` };
    }
  }
  const docs = 'none' in leaf.docs ? [] : [...leaf.docs];
  const unchanged = docs.filter((home) => !candidate.paths.includes(normalPath(homePath(home))));
  if (unchanged.length > 0) {
    return { refused: `the change leaves its documentation as it was: ${unchanged.join(', ')}` };
  }
  const failure = await checks.gate(candidate);
  if (failure !== undefined) return { refused: `the affected gate fails: ${failure}` };
  const scores = [await checks.score(leaf, candidate, false)];
  if ((scores[0]?.confidence ?? 0) < leastTakenScore) {
    scores.push(await checks.score(leaf, candidate, true));
  }
  const last = scores.at(-1) ?? { confidence: 0, reason: 'no score' };
  if (last.confidence < leastTakenScore) {
    return {
      owner: `scored ${String(last.confidence)} after a fresh review, under ${String(leastTakenScore)}: ${last.reason}`,
    };
  }
  return {
    taken: {
      number: leaf.number,
      commits: candidate.commits,
      tests,
      docs,
      scores: scores.map(({ confidence }) => confidence),
      docsNone: candidate.docsNone,
      points: candidate.points.map(({ question, decision }) => `${question}: ${decision}`),
    },
  };
}

/**
 * Takes a `record` or `operation` leaf, which is handed out: by the result it cites, which must
 * not be empty, or refused.
 */
export function takeCited(leaf: PuniPlannedLeaf, cited: string): PuniLeafVerdict {
  if (cited.trim() === '') {
    return { refused: `${leaf.number} cites no result` };
  }
  return {
    taken: {
      number: leaf.number,
      cited: cited.trim(),
      tests: [],
      docs: [],
      scores: [],
      docsNone: [],
      points: [],
    },
  };
}
