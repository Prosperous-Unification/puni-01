import { Annotation } from '@langchain/langgraph';
import {
  afterDiscovery,
  codeFindReplySchema,
  decidedPoints,
  defaultSettleSettings,
  findInput,
  findReplySchema,
  hostPathIn,
  isPercent,
  mergeInput,
  mergeReplySchema,
  needsOwner,
  ownerDecisionSchema,
  type PuniFinder,
  type PuniWorkflowPoint,
  type PuniWorkflowPointCandidate,
  type PuniWorkflowPointCriterion,
  type PuniWorkflowPointProgress,
  rankedPoints,
  refutationsNoted,
  scorablePoints,
  scoreReplySchema,
  scorerProblem,
  settledPoints,
  type PuniPointSettlingSettings,
  takeFound,
  takeMerged,
  type PuniWorkflowPointStepResult,
  takeScores,
} from '@puni-monorepo/shared-points';
import { type } from 'arktype';
import type { PuniServiceCallEnv } from '@puni-monorepo/shared-service';
import {
  createAgentTask,
  type PuniGraphTask,
  type PuniGraphChannelsState,
  type PuniReplyOrigin,
  type PuniReplyVerdict,
  type PuniTestRuns,
  createTask,
} from '@puni-monorepo/shared-workflow';
import { codeFindProblem, type PuniReviewTestSource, testCaseOf } from './find-code';
import { pendingTestOf, proofRunOf, withProofRun } from './point-proofs';
import findStep from './point-find.md' with { type: 'text' };
import mergeStep from './point-merge.md' with { type: 'text' };
import scoreStep from './point-score.md' with { type: 'text' };
import verifyStep from './point-verify.md' with { type: 'text' };
import { stepText } from './step-text';
import { PuniRunStateMissing, PuniWorkflowInputInvalid } from './failures';

const last = <Value>(initial: () => Value) =>
  Annotation<Value>({ reducer: (_, next) => next, default: initial });

export const pointChannels = {
  points: last<readonly PuniWorkflowPoint[]>(() => []),
  candidates: last<readonly PuniWorkflowPointCandidate[]>(() => []),
  added: last<readonly number[]>(() => []),
  passes: last<number>(() => 0),
  authors: Annotation<readonly PuniReplyOrigin[]>({
    reducer: (current, added) => [...current, ...added],
    default: () => [],
  }),
};

export interface PuniWorkflowPointState extends PuniGraphChannelsState, PuniWorkflowPointProgress {
  readonly authors: readonly PuniReplyOrigin[];
}

export type PuniWorkflowPointUpdate = Partial<PuniWorkflowPointProgress> & {
  readonly authors?: readonly PuniReplyOrigin[];
};

export const performPoints = {
  find: { profileHint: 'propose', instructions: stepText(findStep, ['readOnly', 'filePaths']) },
  // Confined by the `prove` hint, as its rounds may run the tests they write.
  findCode: {
    profileHint: 'prove',
    instructions: stepText(findStep, ['provesBugs', 'proofForm', 'filePaths']),
  },
  merge: { profileHint: 'propose', instructions: stepText(mergeStep) },
  score: { profileHint: 'score', instructions: stepText(scoreStep, ['readOnly', 'filePaths']) },
  verify: { profileHint: 'score', instructions: stepText(verifyStep, ['readOnly', 'filePaths']) },
} as const;

export interface PuniWorkflowPointSubject<State> {
  readonly subject: (state: State) => unknown;
  readonly criteria: (state: State) => readonly PuniWorkflowPointCriterion[];
}

const accepted = (update: PuniWorkflowPointUpdate): PuniReplyVerdict<PuniWorkflowPointUpdate> => ({
  kind: 'accepted',
  update,
});
const refused = (code: string, reason: string): PuniReplyVerdict<PuniWorkflowPointUpdate> => ({
  kind: 'refused',
  reason,
  code,
});
const verdict = (
  taken: PuniWorkflowPointStepResult<string>,
  made?: PuniReplyOrigin,
): Promise<PuniReplyVerdict<PuniWorkflowPointUpdate>> =>
  Promise.resolve(
    'update' in taken
      ? accepted({ ...taken.update, ...(made === undefined ? {} : { authors: [made] }) })
      : refused(taken.code, taken.reason),
  );

function pathProblem(reply: object, env: PuniServiceCallEnv): string | undefined {
  const path = hostPathIn(reply, env.workspace.root);
  return path === undefined
    ? undefined
    : `the reply names ${path}; name a file by its path in its repository, not on this host`;
}

export const findVisits = 100;

/** A code review's finders prove bugs in a scratch of `source` that `testRuns` opens for each visit, and `prove` runs their tests at it. */
export interface PuniBugProving<State> {
  readonly isCode: (state: State) => boolean;
  // Read only when a round runs, for no SDK is used while the graph is built.
  readonly testRuns: () => Pick<
    PuniTestRuns,
    'openScratch' | 'differences' | 'closeScratch' | 'newTestFiles' | 'run'
  >;
  readonly source: (state: State) => PuniReviewTestSource;
}

type PuniPointGraphTask<State> = PuniGraphTask<
  State,
  PuniWorkflowPointUpdate | Partial<PuniGraphChannelsState>
>;

/** Runs one pending test, if any, and keeps its run on its point: a continued review runs the rest. */
async function provePoints(
  points: readonly PuniWorkflowPoint[],
  testRuns: Pick<PuniTestRuns, 'run'>,
  source: PuniReviewTestSource,
): Promise<readonly PuniWorkflowPoint[]> {
  const pending = pendingTestOf(points);
  if (pending === undefined) return points;
  const selected = testCaseOf(pending.name);
  if ('problem' in selected) {
    throw new PuniRunStateMissing({ details: { reason: selected.problem } });
  }
  const { name, files, expect } = pending;
  const outcome = await testRuns.run({
    source,
    selector: { kind: 'case', ...selected },
    files,
    expect,
  });
  const run = proofRunOf(outcome, source);
  return refutationsNoted(withProofRun(points, pending, { name, files, expect, run }));
}

export function nextAfterProof({
  points,
}: Pick<PuniWorkflowPointState, 'points'>): 'prove' | 'score' | 'settle' {
  if (pendingTestOf(points) !== undefined) return 'prove';
  return scorablePoints(points).length === 0 ? 'settle' : 'score';
}

export const proveTargets = ['prove', 'score', 'settle'] as const;

/** The workflow enters at `find`, or at `find-code` for a code review, and draws the edges out of `prove` and `settle`; a discovery that finds no point goes to `none`. */
export function createFindingTasks<State extends PuniWorkflowPointState>(
  spec: PuniWorkflowPointSubject<State> & {
    readonly maxRuns: (state: State) => number;
    readonly alwaysEvidence?: ((state: State) => boolean) | undefined;
    readonly none: string;
    readonly settings: (state: State) => PuniPointSettlingSettings | undefined;
    readonly proving: PuniBugProving<State>;
  },
): {
  readonly find: PuniPointGraphTask<State>;
  readonly findCode: PuniPointGraphTask<State>;
  readonly merge: PuniPointGraphTask<State>;
  readonly prove: PuniGraphTask<State, PuniWorkflowPointUpdate>;
  readonly score: PuniPointGraphTask<State>;
  readonly settle: PuniGraphTask<State, PuniWorkflowPointUpdate>;
} {
  const { subject, criteria, maxRuns, none, proving } = spec;
  const finderOf = (state: State): PuniFinder => (proving.isCode(state) ? 'find-code' : 'find');
  const onward = (
    state: State,
    added: readonly number[],
    points: readonly PuniWorkflowPoint[],
    finder: PuniFinder,
  ) => {
    const next = afterDiscovery({ added, points }, maxRuns(state), { finder });
    if (next === 'score' && pendingTestOf(points) !== undefined) return 'prove';
    return next === 'none' ? none : next;
  };
  const found = (reply: typeof findReplySchema.infer, state: State) =>
    takeFound(reply, state.added, criteria(state), spec.alwaysEvidence?.(state));
  return {
    find: createAgentTask<State, PuniWorkflowPointUpdate, typeof findReplySchema>('find', {
      ...performPoints.find,
      visits: findVisits,
      input: (state) => findInput(subject(state), criteria(state), state.added),
      reply: {
        schema: findReplySchema,
        judge: (reply, state, env, { made }) => {
          const path = pathProblem(reply.candidates, env);
          if (path !== undefined) return Promise.resolve(refused('host-path', path));
          return verdict(found(reply, state), made);
        },
      },
      then: {
        targets: ['merge', 'find', 'score', none],
        route: ({ added }, state) =>
          added === undefined ? 'merge' : onward(state, added, state.points, 'find'),
      },
    }),
    findCode: createAgentTask<State, PuniWorkflowPointUpdate, typeof codeFindReplySchema>(
      'find-code',
      {
        ...performPoints.findCode,
        visits: findVisits,
        input: (state) => findInput(subject(state), criteria(state), state.added),
        visitWorkspace: (state) => ({
          scratches: proving.testRuns(),
          source: proving.source(state),
        }),
        reply: {
          schema: codeFindReplySchema,
          judge: async (reply, state, env, stamp) => {
            const path = pathProblem(reply.candidates, env);
            if (path !== undefined) return refused('host-path', path);
            const taken = found(reply, state);
            if (!('update' in taken)) return refused(taken.code, taken.reason);
            const source = proving.source(state);
            const problem = await codeFindProblem(reply, proving.testRuns(), source, stamp);
            if (problem !== undefined) return refused(problem.code, problem.reason);
            return verdict(taken, stamp.made);
          },
        },
        then: {
          targets: ['merge', 'find-code', 'prove', 'score', none],
          route: ({ added }, state) =>
            added === undefined ? 'merge' : onward(state, added, state.points, 'find-code'),
        },
      },
    ),
    merge: createAgentTask<State, PuniWorkflowPointUpdate, typeof mergeReplySchema>('merge', {
      ...performPoints.merge,
      input: mergeInput,
      reply: {
        schema: mergeReplySchema,
        judge: (reply, state, _env, { made }) =>
          verdict(takeMerged(reply, state, { bugSurvives: proving.isCode(state) }), made),
      },
      then: {
        targets: ['find', 'find-code', 'prove', 'score', none],
        route: ({ added = [], points = [] }, state) =>
          onward(state, added, points, finderOf(state)),
      },
    }),
    // One test per visit, so a review with more pending tests blocks and a continued run runs the rest.
    prove: createTask<State, PuniWorkflowPointUpdate>('prove', {
      visits: findVisits,
      run: async (state) => ({
        points: await provePoints(state.points, proving.testRuns(), proving.source(state)),
      }),
    }),
    score: createAgentTask<State, PuniWorkflowPointUpdate, typeof scoreReplySchema>('score', {
      ...performPoints.score,
      input: (state) => ({
        subject: subject(state),
        criteria: criteria(state),
        points: scorablePoints(state.points),
      }),
      reply: {
        schema: scoreReplySchema,
        judge: (reply, { points, authors }, env, { made }) => {
          const scorer = scorerProblem(authors, made);
          if (scorer !== undefined) return Promise.resolve(refused('scorer', scorer));
          const path = pathProblem(reply.scores, env);
          if (path !== undefined) return Promise.resolve(refused('host-path', path));
          return verdict(takeScores(reply, points));
        },
      },
      then: 'settle',
    }),
    settle: createTask<State, PuniWorkflowPointUpdate>('settle', {
      run: (state) => {
        const settings = spec.settings(state);
        return Promise.resolve(
          settings === undefined ? {} : { points: settledPoints(state.points, settings) },
        );
      },
    }),
  };
}

const resolveReply = type({
  '+': 'reject',
  decisions: ownerDecisionSchema.array().atLeastLength(1),
});

export const resolveInput = {
  description: 'off (the default), mixed or owner: whether each point is resolved, and by whom.',
  optional: true,
} as const;

export function readResolve(inputs: Readonly<Record<string, string>>): 'off' | 'mixed' | 'owner' {
  const { resolve = 'off' } = inputs;
  if (resolve !== 'off' && resolve !== 'mixed' && resolve !== 'owner') {
    throw new PuniWorkflowInputInvalid({
      details: { reason: `the input resolve is ${resolve}, which is not off, mixed or owner` },
    });
  }
  return resolve;
}

export const cutInputs = {
  'min-impact': {
    description: `An impact, a percentage from 0 to 100 (default ${String(defaultSettleSettings.minImpact)}): a point below it is only noted.`,
    optional: true,
  },
  'min-confidence': {
    description: `A confidence, a percentage from 0 to 100 (default 0): a point below it, and below impact ${String(defaultSettleSettings.ownerAt)}, is only noted.`,
    optional: true,
  },
} as const;

export function readCuts(
  inputs: Readonly<Record<string, string>>,
): Pick<PuniPointSettlingSettings, 'minConfidence'> &
  Partial<Pick<PuniPointSettlingSettings, 'minImpact'>> {
  const read = (name: string, valid: (value: number) => boolean, range: string) => {
    const text = inputs[name];
    if (text === undefined) return undefined;
    const value = Number(text);
    if (text.trim() === '' || !valid(value)) {
      throw new PuniWorkflowInputInvalid({
        details: { reason: `the input ${name} is ${text}, which is not ${range}` },
      });
    }
    return value;
  };
  const percentage = 'a percentage, a whole number from 0 to 100';
  const minImpact = read('min-impact', isPercent, percentage);
  const minConfidence = read('min-confidence', isPercent, percentage);
  return {
    ...(minImpact === undefined ? {} : { minImpact }),
    ...(minConfidence === undefined ? {} : { minConfidence }),
  };
}

export function settleSettingsOf(
  inputs: Readonly<Record<string, string>>,
): PuniPointSettlingSettings | undefined {
  const resolve = readResolve(inputs);
  const cuts = readCuts(inputs);
  return resolve === 'off' ? undefined : { ...defaultSettleSettings, ...cuts, resolve };
}

export function waitsForOwner({ puniInputs, points }: PuniWorkflowPointState): boolean {
  return readResolve(puniInputs) !== 'off' && points.some(needsOwner);
}

export function createResolutionTask<State extends PuniWorkflowPointState>(
  done: string,
): PuniGraphTask<State, PuniWorkflowPointUpdate | Partial<PuniGraphChannelsState>> {
  return createAgentTask<State, PuniWorkflowPointUpdate, typeof resolveReply>('resolve', {
    performer: 'person',
    // The owner may decide a few points per ticket; a hundred tickets end the run.
    visits: 100,
    instructions:
      'Decide the points in needsYou: choose an option, give another answer, dismiss it or defer it, each with a reason. You may decide some now and the rest on the next ticket, and overrule any in resolved.',
    input: ({ points }) => ({
      needsYou: rankedPoints(points.filter(needsOwner)),
      resolved: rankedPoints(points.filter((point) => !needsOwner(point))),
    }),
    reply: {
      schema: resolveReply,
      judge: ({ decisions }, { points }) => {
        const decided = decidedPoints(points, decisions);
        return Promise.resolve(
          decided.problem === undefined
            ? accepted({ points: decided.value })
            : refused('decisions', decided.problem),
        );
      },
    },
    then: {
      targets: ['resolve', done],
      route: ({ points = [] }) => (points.some(needsOwner) ? 'resolve' : done),
    },
  });
}
