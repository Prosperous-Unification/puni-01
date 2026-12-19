import { percentText, type PuniPercent } from '@puni-monorepo/shared-points';
import { testReferenceOf } from './contract';
import type { PuniLeafCandidate, PuniTestReference, PuniTestRun } from './contract';
import { homePath, isWithin, normalPath, type PuniPlannedLeaf } from './leaf-schedule';

interface PuniLeafScore {
  readonly confidence: PuniPercent;
  readonly reason: string;
}

/** Leaf acceptance requires the declared base failure and a passing candidate selection before gate and review. */
export interface PuniLeafChecks {
  /** `without`: only the change's test files are put on its base. */
  runTest(
    candidate: PuniLeafCandidate,
    test: string | PuniTestReference,
    side: 'with' | 'without',
  ): Promise<PuniTestRun>;
  gate(candidate: PuniLeafCandidate): Promise<string | undefined>;
  score(
    leaf: PuniPlannedLeaf,
    candidate: PuniLeafCandidate,
    review: 'first' | 'fresh',
  ): Promise<PuniLeafScore>;
}

export interface PuniTakenLeaf {
  readonly number: string;
  readonly commits?: readonly string[] | undefined;
  readonly cited?: string | undefined;
  readonly tests: readonly string[];
  readonly docs: readonly string[];
  readonly scores: readonly PuniPercent[];
  readonly docsNone: readonly string[];
  /** Each as `question: decision`. */
  readonly points: readonly string[];
}

export type PuniLeafVerdict =
  { readonly taken: PuniTakenLeaf } | { readonly refused: string } | { readonly owner: string };

export const leastTakenScore: PuniPercent = 80;

/** A score never clears a failed check; under {@link leastTakenScore} one fresh review, then the owner. */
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
  const tests: string[] = [];
  for (const declaration of 'none' in leaf.tests ? [] : leaf.tests) {
    const reference = testReferenceOf(declaration);
    if ('problem' in reference) return { refused: reference.problem };
    const { name } = reference;
    const test =
      reference.expect === undefined && reference.expectedCase === undefined ? name : reference;
    tests.push(name);
    const without = await checks.runTest(candidate, test, 'without');
    if (without.kind === 'passed') {
      return { refused: `the test ${name} passes without the change` };
    }
    if (without.kind === 'broken') {
      return {
        refused: `the test ${name} did not run without the change, so it proves nothing: ${without.why}`,
      };
    }
    if ((await checks.runTest(candidate, test, 'with')).kind !== 'passed') {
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
  const scores = [await checks.score(leaf, candidate, 'first')];
  if ((scores[0]?.confidence ?? 0) < leastTakenScore) {
    scores.push(await checks.score(leaf, candidate, 'fresh'));
  }
  const last = scores.at(-1) ?? { confidence: 0, reason: 'no score' };
  if (last.confidence < leastTakenScore) {
    return {
      owner: `scored ${percentText(last.confidence)} after a fresh review, under ${percentText(leastTakenScore)}: ${last.reason}`,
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

/** Takes a leaf that changes no code on the result its doer cites, unchanged by bug proofs: nothing in it can run, so no run proves it. */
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
