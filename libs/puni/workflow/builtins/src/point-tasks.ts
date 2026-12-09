import { Annotation } from '@langchain/langgraph';
import {
  afterDiscovery,
  decidedPoints,
  defaultSettleSettings,
  findInput,
  findReplySchema,
  hostPathIn,
  isPercent,
  mayRedo,
  mergeInput,
  mergeReplySchema,
  needsOwner,
  ownerDecisionSchema,
  type PuniWorkflowPoint,
  type PuniWorkflowPointCandidate,
  type PuniWorkflowPointCriterion,
  type PuniWorkflowPointProgress,
  rankedPoints,
  scoreReplySchema,
  scorerProblem,
  settledPoints,
  type PuniPointSettlingSettings,
  takeChecks,
  takeFound,
  takeMerged,
  type PuniWorkflowPointStepResult,
  takeScores,
  verifyInput,
  verifyReplySchema,
} from '@puni-monorepo/shared-points';
import { type } from 'arktype';
import type { PuniServiceCallEnv } from '@puni-monorepo/shared-service';
import {
  createAgentTask,
  type PuniGraphTask,
  type PuniGraphChannelsState,
  type PuniReplyOrigin,
  type PuniReplyVerdict,
  createTask,
} from '@puni-monorepo/shared-workflow';
import findStep from './point-find.md' with { type: 'text' };
import mergeStep from './point-merge.md' with { type: 'text' };
import scoreStep from './point-score.md' with { type: 'text' };
import verifyStep from './point-verify.md' with { type: 'text' };
import { stepText } from './step-text';
import { PuniWorkflowInputInvalid } from './failures';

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
  merge: { profileHint: 'propose', instructions: stepText(mergeStep) },
  score: { profileHint: 'score', instructions: stepText(scoreStep) },
  verify: { profileHint: 'score', instructions: stepText(verifyStep) },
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

export function pathProblem(reply: object, env: PuniServiceCallEnv): string | undefined {
  const path = hostPathIn(reply, env.workspace.root);
  return path === undefined
    ? undefined
    : `the reply names ${path}; name a file by its path in its repository, not on this host`;
}

/** The workflow enters at `find` and draws the edge out of `settle`; a discovery that finds no point goes to `none`. */
export function createFindingTasks<State extends PuniWorkflowPointState>(
  spec: PuniWorkflowPointSubject<State> & {
    readonly maxRuns: (state: State) => number;
    readonly alwaysEvidence?: ((state: State) => boolean) | undefined;
    readonly none: string;
    readonly settings: (state: State) => PuniPointSettlingSettings | undefined;
  },
): {
  readonly find: PuniGraphTask<State, PuniWorkflowPointUpdate | Partial<PuniGraphChannelsState>>;
  readonly merge: PuniGraphTask<State, PuniWorkflowPointUpdate | Partial<PuniGraphChannelsState>>;
  readonly score: PuniGraphTask<State, PuniWorkflowPointUpdate | Partial<PuniGraphChannelsState>>;
  readonly settle: PuniGraphTask<State, PuniWorkflowPointUpdate>;
} {
  const { subject, criteria, maxRuns, none } = spec;
  const onward = (state: State, added: readonly number[], points: readonly PuniWorkflowPoint[]) => {
    const next = afterDiscovery({ added, points }, maxRuns(state));
    return next === 'none' ? none : next;
  };
  return {
    find: createAgentTask<State, PuniWorkflowPointUpdate, typeof findReplySchema>('find', {
      ...performPoints.find,
      input: (state) => findInput(subject(state), criteria(state), state.added),
      reply: {
        schema: findReplySchema,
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
    merge: createAgentTask<State, PuniWorkflowPointUpdate, typeof mergeReplySchema>('merge', {
      ...performPoints.merge,
      input: mergeInput,
      reply: {
        schema: mergeReplySchema,
        judge: (reply, state, _env, { made }) => verdict(takeMerged(reply, state), made),
      },
      then: {
        targets: ['find', 'score', none],
        route: ({ added = [], points = [] }, state) => onward(state, added, points),
      },
    }),
    score: createAgentTask<State, PuniWorkflowPointUpdate, typeof scoreReplySchema>('score', {
      ...performPoints.score,
      input: (state) => ({
        subject: subject(state),
        criteria: criteria(state),
        points: state.points,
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

export function createVerificationTask<State extends PuniWorkflowPointState>(
  spec: PuniWorkflowPointSubject<State> & {
    readonly digest: (state: State) => string;
    readonly rounds: number;
    readonly redo: string;
    readonly done: string;
  },
): PuniGraphTask<State, PuniWorkflowPointUpdate | Partial<PuniGraphChannelsState>> {
  const { subject, criteria, digest, rounds, redo, done } = spec;
  return createAgentTask<State, PuniWorkflowPointUpdate, typeof verifyReplySchema>('verify', {
    ...performPoints.verify,
    input: (state) => verifyInput(subject(state), criteria(state), state.points, digest(state)),
    reply: {
      schema: verifyReplySchema,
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
