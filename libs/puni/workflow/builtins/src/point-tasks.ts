import { Annotation } from '@langchain/langgraph';
import {
  afterDiscovery,
  decidePoints,
  defaultSettleSettings,
  findInput,
  findReply,
  hostPathIn,
  mayRedo,
  mergeInput,
  mergeReply,
  needsOwner,
  ownerDecision,
  type PuniWorkflowPoint,
  type PuniWorkflowPointCandidate,
  type PuniWorkflowPointCriterion,
  type PuniWorkflowPointProgress,
  rankPoints,
  scoreReply,
  scorerProblem,
  settlePoints,
  type PuniSettleSettings,
  takeChecks,
  takeFound,
  takeMerged,
  type PuniWorkflowPointStepResult,
  takeScores,
  verifyInput,
  verifyReply,
} from '@puni-monorepo/shared-points';
import { type } from 'arktype';
import type { PuniServiceCallEnv } from '@puni-monorepo/shared-service';
import {
  agentTask,
  type PuniGraphTask,
  type PuniState,
  type PuniReplyOrigin,
  type PuniReplyVerdict,
  runTask,
} from '@puni-monorepo/shared-workflow';
import findStep from './point-find.md' with { type: 'text' };
import mergeStep from './point-merge.md' with { type: 'text' };
import scoreStep from './point-score.md' with { type: 'text' };
import verifyStep from './point-verify.md' with { type: 'text' };
import { stepText } from './step-text';

/** A channel holding the last value written to it. */
const last = <Value>(initial: () => Value) =>
  Annotation<Value>({ reducer: (_, next) => next, default: initial });

/**
 * The channels of a workflow that finds and resolves points, spread into its `Annotation.Root`: its
 * `PuniWorkflowPointProgress`, and `authors`, how each reply that wrote points was made, which keeps every value
 * written to it.
 */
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

/** The part of a state {@link pointChannels} gives: the progress of its points, and their authors. */
export interface PuniPointState extends PuniState, PuniWorkflowPointProgress {
  readonly authors: readonly PuniReplyOrigin[];
}

/** What a point task writes: its progress, and how a reply that wrote points was made. */
export type PuniPointUpdate = Partial<PuniWorkflowPointProgress> & {
  readonly authors?: readonly PuniReplyOrigin[];
};

/** How each step of points is performed and what it is told. */
export const performPoints = {
  find: { profileHint: 'propose', instructions: stepText(findStep) },
  merge: { profileHint: 'propose', instructions: stepText(mergeStep) },
  score: { profileHint: 'score', instructions: stepText(scoreStep) },
  verify: { profileHint: 'score', instructions: stepText(verifyStep) },
} as const;

/** What a workflow's points are about, and how they are found. */
export interface PuniPointSubject<State> {
  readonly subject: (state: State) => unknown;
  readonly criteria: (state: State) => readonly PuniWorkflowPointCriterion[];
}

const accepted = (update: PuniPointUpdate): PuniReplyVerdict<PuniPointUpdate> => ({
  kind: 'accepted',
  update,
});
const refused = (code: string, reason: string): PuniReplyVerdict<PuniPointUpdate> => ({
  kind: 'refused',
  reason,
  code,
});
/** What a step made of a reply, as its judge answers it; one that wrote points adds how it was made, `made`, to the authors. */
const verdict = (
  taken: PuniWorkflowPointStepResult<string>,
  made?: PuniReplyOrigin,
): Promise<PuniReplyVerdict<PuniPointUpdate>> =>
  Promise.resolve(
    'update' in taken
      ? accepted({ ...taken.update, ...(made === undefined ? {} : { authors: [made] }) })
      : refused(taken.code, taken.reason),
  );

/** Why a reply that names a path of the host the run works on is refused, or `undefined`. */
export function pathProblem(reply: object, env: PuniServiceCallEnv): string | undefined {
  const path = hostPathIn(reply, env.workspace.root);
  return path === undefined
    ? undefined
    : `the reply names ${path}; name a file by its path in its repository, not on this host`;
}

/**
 * The nodes `find`, `merge`, `score` and `settle`: independent discovery runs until one after the
 * first adds nothing or `maxRuns` is reached, each run's candidates merged into the points, then
 * an independent scorer, then the settling rules, unless `settings` answers none. A discovery that finds no point goes to `none`.
 * `alwaysEvidence` answers, for each state, whether every point must cite evidence.
 * The workflow enters at `find` and draws the edge out of `settle`.
 */
export function findingTasks<State extends PuniPointState>(
  spec: PuniPointSubject<State> & {
    readonly maxRuns: (state: State) => number;
    /** Whether a point of any kind must cite evidence in `state`; by default only some kinds must. */
    readonly alwaysEvidence?: ((state: State) => boolean) | undefined;
    readonly none: string;
    readonly settings: (state: State) => PuniSettleSettings | undefined;
  },
): {
  readonly find: PuniGraphTask<State, PuniPointUpdate | Partial<PuniState>>;
  readonly merge: PuniGraphTask<State, PuniPointUpdate | Partial<PuniState>>;
  readonly score: PuniGraphTask<State, PuniPointUpdate | Partial<PuniState>>;
  readonly settle: PuniGraphTask<State, PuniPointUpdate>;
} {
  const { subject, criteria, maxRuns, none } = spec;
  const onward = (state: State, added: readonly number[], points: readonly PuniWorkflowPoint[]) => {
    const next = afterDiscovery({ added, points }, maxRuns(state));
    return next === 'none' ? none : next;
  };
  return {
    find: agentTask<State, PuniPointUpdate, typeof findReply>('find', {
      ...performPoints.find,
      input: (state) => findInput(subject(state), criteria(state), state.added),
      reply: {
        schema: findReply,
        judge: (reply, state, env, { made }) => {
          const path = pathProblem(reply.candidates, env);
          if (path !== undefined) return Promise.resolve(refused('host-path', path));
          return verdict(
            takeFound(reply, state.added, criteria(state), spec.alwaysEvidence?.(state)),
            made,
          );
        },
      },
      then: {
        targets: ['merge', 'find', 'score', none],
        route: ({ added }, state) =>
          added === undefined ? 'merge' : onward(state, added, state.points),
      },
    }),
    merge: agentTask<State, PuniPointUpdate, typeof mergeReply>('merge', {
      ...performPoints.merge,
      input: mergeInput,
      reply: {
        schema: mergeReply,
        judge: (reply, state, _env, { made }) => verdict(takeMerged(reply, state), made),
      },
      then: {
        targets: ['find', 'score', none],
        route: ({ added = [], points = [] }, state) => onward(state, added, points),
      },
    }),
    score: agentTask<State, PuniPointUpdate, typeof scoreReply>('score', {
      ...performPoints.score,
      input: (state) => ({
        subject: subject(state),
        criteria: criteria(state),
        points: state.points,
      }),
      reply: {
        schema: scoreReply,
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
    settle: runTask<State, PuniPointUpdate>('settle', {
      run: (state) => {
        const settings = spec.settings(state);
        return Promise.resolve(
          settings === undefined ? {} : { points: settlePoints(state.points, settings) },
        );
      },
    }),
  };
}

/**
 * The node `verify`: an independent agent checks each decided change against the subject, whose
 * digest `digest` answers. One that is missing goes to `redo` until `rounds` passes are used, then
 * everything goes to `done`.
 */
export function verifyTask<State extends PuniPointState>(
  spec: PuniPointSubject<State> & {
    readonly digest: (state: State) => string;
    readonly rounds: number;
    readonly redo: string;
    readonly done: string;
  },
): PuniGraphTask<State, PuniPointUpdate | Partial<PuniState>> {
  const { subject, criteria, digest, rounds, redo, done } = spec;
  return agentTask<State, PuniPointUpdate, typeof verifyReply>('verify', {
    ...performPoints.verify,
    input: (state) => verifyInput(subject(state), criteria(state), state.points, digest(state)),
    reply: {
      schema: verifyReply,
      judge: (reply, state, env) => {
        const path = pathProblem(reply, env);
        if (path !== undefined) return Promise.resolve(refused('host-path', path));
        return verdict(takeChecks(reply, state.points, digest(state), criteria(state)));
      },
    },
    then: {
      targets: [redo, done],
      route: ({ points = [] }, state) =>
        mayRedo({ points, passes: state.passes }, digest(state), rounds) ? redo : done,
    },
  });
}

const resolveReply = type({ '+': 'reject', decisions: ownerDecision.array().atLeastLength(1) });

/** The inputs of a workflow that ends with its points resolved only when asked. */
export const resolveInput = {
  description: 'off (the default), mixed or owner: whether each point is resolved, and by whom.',
  optional: true,
} as const;

/** The input `resolve` as {@link resolveInput} says, refused naming it when it is another word. */
export function readResolve(inputs: Readonly<Record<string, string>>): 'off' | 'mixed' | 'owner' {
  const { resolve = 'off' } = inputs;
  if (resolve !== 'off' && resolve !== 'mixed' && resolve !== 'owner') {
    throw new Error(`the input resolve is ${resolve}, which is not off, mixed or owner`);
  }
  return resolve;
}

/** The inputs that cut minor points: below them a point is only noted, as {@link PuniSettleSettings} says. */
export const cutInputs = {
  'min-impact': {
    description: `An impact from 1 to 10 (default ${String(defaultSettleSettings.minImpact)}): a point below it is only noted.`,
    optional: true,
  },
  'min-confidence': {
    description: `A confidence from 0 to 1 (default 0): a point below it, and below impact ${String(defaultSettleSettings.ownerAt)}, is only noted.`,
    optional: true,
  },
} as const;

/**
 * The inputs `min-impact` and `min-confidence`, each left out when not given.
 *
 * @throws Error naming an input that is not a number in its range.
 */
export function readCuts(
  inputs: Readonly<Record<string, string>>,
): Pick<PuniSettleSettings, 'minConfidence'> & Partial<Pick<PuniSettleSettings, 'minImpact'>> {
  const read = (name: string, valid: (value: number) => boolean, range: string) => {
    const text = inputs[name];
    if (text === undefined) return undefined;
    const value = Number(text);
    if (text.trim() === '' || !valid(value)) {
      throw new Error(`the input ${name} is ${text}, which is not ${range}`);
    }
    return value;
  };
  const minImpact = read(
    'min-impact',
    (value) => Number.isInteger(value) && value >= 1 && value <= 10,
    'a whole number from 1 to 10',
  );
  const minConfidence = read(
    'min-confidence',
    (value) => value >= 0 && value <= 1,
    'a number from 0 to 1',
  );
  return {
    ...(minImpact === undefined ? {} : { minImpact }),
    ...(minConfidence === undefined ? {} : { minConfidence }),
  };
}

/** The settling settings the inputs `resolve`, `min-impact` and `min-confidence` ask for, none when `resolve` is off. */
export function settleSettingsOf(
  inputs: Readonly<Record<string, string>>,
): PuniSettleSettings | undefined {
  const resolve = readResolve(inputs);
  const cuts = readCuts(inputs);
  return resolve === 'off' ? undefined : { ...defaultSettleSettings, ...cuts, resolve };
}

/** Whether the owner still has points to decide in a run that resolves its points. */
export function waitsForOwner({ puniInputs, points }: PuniPointState): boolean {
  return readResolve(puniInputs) !== 'off' && points.some(needsOwner);
}

/** The node `resolve`: the owner decides points, over as many tickets as they like, until none needs them; then `done`. */
export function resolveTask<State extends PuniPointState>(
  done: string,
): PuniGraphTask<State, PuniPointUpdate | Partial<PuniState>> {
  return agentTask<State, PuniPointUpdate, typeof resolveReply>('resolve', {
    performer: 'person',
    instructions:
      'Decide the points in needsYou: choose an option, give another answer, dismiss it or defer it, each with a reason. You may decide some now and the rest on the next ticket, and overrule any in resolved.',
    input: ({ points }) => ({
      needsYou: rankPoints(points.filter(needsOwner)),
      resolved: rankPoints(points.filter((point) => !needsOwner(point))),
    }),
    reply: {
      schema: resolveReply,
      judge: ({ decisions }, { points }) => {
        const decided = decidePoints(points, decisions);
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
