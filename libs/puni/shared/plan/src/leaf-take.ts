import { type } from 'arktype';
import { percentText, type PuniPercent } from '@puni-monorepo/shared-points';
import { testReferenceOf, testSelectorOf } from './contract';
import type { PuniLeafCandidate, PuniTestReference, PuniTestRun } from './contract';
import { homePath, isWithin, normalPath, type PuniPlannedLeaf } from './leaf-schedule';

interface PuniLeafScore {
  readonly confidence: PuniPercent;
  readonly reason: string;
}

const revision = /^[a-f0-9]{40}$/u;
const observedTasks = type({
  base: revision,
  head: revision,
  selectedHead: revision,
  tree: revision,
  nxBase: revision,
  nxHead: revision,
  kind: "'nx'",
  rangeMatches: 'true',
  code: '0',
  selection: 'string',
  tasks: type({ task: 'string', status: "'success'" }).array().atLeastLength(1),
});
const completedTasks = type({
  run: { command: 'string' },
  tasks: type({
    taskId: 'string',
    hash: 'string > 0',
    projectName: 'string',
    target: 'string',
    status: '0',
    cacheStatus: "'cache-miss'",
  }).array(),
});
const projectGraph = type({
  nodes: {
    '[string]': {
      ['data']: {
        targets: {
          '[string]': {
            'cache?': 'boolean',
            'metadata?': { 'deliveryProof?': 'string' },
          },
        },
      },
    },
  },
});

/** A successful profile must account for every hashed task in the same Nx invocation.
 * Each resolved target, including dependencies, must opt into service-independent proof. */
function acceptsTaskProof(
  candidate: PuniLeafCandidate,
  observation: unknown,
  run: unknown,
  graph: unknown,
) {
  if (
    !observedTasks.allows(observation) ||
    !completedTasks.allows(run) ||
    !projectGraph.allows(graph)
  )
    return false;
  if (
    observation.base !== candidate.base ||
    observation.nxBase !== candidate.base ||
    observation.head !== candidate.commit ||
    observation.nxHead !== candidate.commit ||
    observation.selectedHead !== candidate.commit
  )
    return false;
  if (run.run.command !== observation.selection || observation.tasks.length !== run.tasks.length)
    return false;
  const selected = new Set(observation.tasks.map(({ task }) => task));
  return (
    run.tasks.every(({ taskId, projectName, target }) => {
      const policy = graph.nodes[projectName]?.data.targets[target];
      return (
        taskId === `${projectName}:${target}` &&
        selected.delete(taskId) &&
        policy?.cache === true &&
        policy.metadata?.deliveryProof === 'service-independent'
      );
    }) && selected.size === 0
  );
}

/** Run each selector on its declared side. The candidate gate receives the proven selectors and the policy for crediting a completed Nx run. */
export interface PuniLeafChecks {
  /** `without`: only the change's test files are put on its base. */
  runTest(
    candidate: PuniLeafCandidate,
    test: string | PuniTestReference,
    side: 'with' | 'without',
  ): Promise<PuniTestRun>;
  gate(
    candidate: PuniLeafCandidate,
    context?: {
      readonly stage: 'candidate';
      readonly acceptsTaskProof: (row: unknown, run: unknown, graph: unknown) => boolean;
      readonly selectors: readonly PuniTestReference[];
    },
  ): Promise<string | undefined>;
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

/** Check path bounds and changed documentation before starting proof. Only the intended base failure and a passing candidate reach the affected gate and scored review. Only successful, service-independent Nx tasks with matching invocation evidence can earn cache credit. Under {@link leastTakenScore} one fresh review precedes owner review. */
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
  const docs = 'none' in leaf.docs ? [] : [...leaf.docs];
  const unchanged = docs.filter((home) => !candidate.paths.includes(normalPath(homePath(home))));
  if (unchanged.length > 0) {
    return { refused: `the change leaves its documentation as it was: ${unchanged.join(', ')}` };
  }
  const selectors: PuniTestReference[] = [];
  for (const declaration of 'none' in leaf.tests ? [] : leaf.tests) {
    const reference = testReferenceOf(declaration);
    if ('problem' in reference) return { refused: reference.problem };
    const selector = testSelectorOf(reference);
    if ('problem' in selector) return { refused: selector.problem };
    selectors.push(reference);
  }
  const run = (reference: PuniTestReference, side: 'with' | 'without') => {
    const test =
      reference.expect === undefined && reference.expectedCase === undefined
        ? reference.name
        : reference;
    return checks.runTest(candidate, test, side);
  };
  for (const reference of selectors) {
    const { name } = reference;
    const without = await run(reference, 'without');
    if (without.kind === 'passed') {
      return { refused: `the test ${name} passes without the change` };
    }
    if (without.kind === 'broken') {
      return {
        refused: `the test ${name} did not run without the change, so it proves nothing: ${without.why}`,
      };
    }
  }
  for (const reference of selectors) {
    if ((await run(reference, 'with')).kind !== 'passed') {
      return { refused: `the test ${reference.name} fails with the change` };
    }
  }
  const failure = await checks.gate(candidate, {
    stage: 'candidate',
    selectors,
    acceptsTaskProof: acceptsTaskProof.bind(undefined, candidate),
  });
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
      tests: selectors.map(({ name }) => name),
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
