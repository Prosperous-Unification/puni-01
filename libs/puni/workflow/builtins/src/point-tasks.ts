import { Annotation } from '@langchain/langgraph';
import {
  decidePoints,
  defaultSettleSettings,
  discoveryIsOver,
  findReply,
  hostPathIn,
  isUndone,
  judgeCandidates,
  mergeCandidates,
  mergeReply,
  needsOwner,
  ownerDecision,
  type Point,
  type PointCandidate,
  rankPoints,
  scorePoints,
  scoreReply,
  settlePoints,
  type SettleSettings,
  verifyPoints,
  verifyReply,
} from '@puni-monorepo/shared-points';
import { type } from 'arktype';
import type { Env } from '@puni-monorepo/shared-service';
import {
  agentTask,
  type GraphTask,
  type PuniState,
  type ReplyVerdict,
  runTask,
} from '@puni-monorepo/shared-workflow';
import findStep from './point-find.md' with { type: 'text' };
import mergeStep from './point-merge.md' with { type: 'text' };
import scoreStep from './point-score.md' with { type: 'text' };
import verifyStep from './point-verify.md' with { type: 'text' };
import { stepText } from './step-text';

/** A criterion points are found by. */
export interface PointCriterion {
  readonly id: string;
  readonly goal: string;
}

/** A channel holding the last value written to it. */
const last = <Value>(initial: () => Value) =>
  Annotation<Value>({ reducer: (_, next) => next, default: initial });

/**
 * The channels of a workflow that finds and resolves points, spread into its `Annotation.Root`: the
 * points, the candidates waiting to be merged, how many points each discovery run added, and how
 * often the subject was changed since its owner last answered.
 */
export const pointChannels = {
  points: last<readonly Point[]>(() => []),
  candidates: last<readonly PointCandidate[]>(() => []),
  added: last<readonly number[]>(() => []),
  passes: last<number>(() => 0),
};

/** The part of a state {@link pointChannels} gives. */
export interface PointState extends PuniState {
  readonly points: readonly Point[];
  readonly candidates: readonly PointCandidate[];
  readonly added: readonly number[];
  readonly passes: number;
}

/** What a point task writes. */
export interface PointUpdate {
  readonly points?: readonly Point[];
  readonly candidates?: readonly PointCandidate[];
  readonly added?: readonly number[];
  readonly passes?: number;
}

/** What a workflow's points are about, and how they are found. */
export interface PointSubject<State> {
  readonly subject: (state: State) => unknown;
  readonly criteria: (state: State) => readonly PointCriterion[];
}

const accepted = (update: PointUpdate): ReplyVerdict<PointUpdate> => ({ kind: 'accepted', update });
const refused = (code: string, reason: string): ReplyVerdict<PointUpdate> => ({
  kind: 'refused',
  reason,
  code,
});
const idsOf = (criteria: readonly PointCriterion[]) => criteria.map(({ id }) => id);

/** Why a reply that names a path of the host the run works on is refused, or `undefined`. */
function pathProblem(reply: object, env: Env): string | undefined {
  const path = hostPathIn(reply, env.workspace.root);
  return path === undefined
    ? undefined
    : `the reply names ${path}; name a file by its path in its repository, not on this host`;
}

/**
 * The nodes `find`, `merge`, `score` and `settle`: independent discovery runs until one after the
 * first adds nothing or `maxRuns` is reached, each run's candidates merged into the points, then
 * an independent scorer, then the settling rules, unless `settings` answers none. A discovery that finds no point goes to `none`.
 * The workflow enters at `find` and draws the edge out of `settle`.
 */
export function findingTasks<State extends PointState>(
  spec: PointSubject<State> & {
    readonly maxRuns: (state: State) => number;
    /** Whether a point of any kind must cite evidence. */
    readonly alwaysEvidence?: boolean | undefined;
    readonly none: string;
    readonly settings: (state: State) => SettleSettings | undefined;
  },
): {
  readonly find: GraphTask<State, PointUpdate | Partial<PuniState>>;
  readonly merge: GraphTask<State, PointUpdate | Partial<PuniState>>;
  readonly score: GraphTask<State, PointUpdate | Partial<PuniState>>;
  readonly settle: GraphTask<State, PointUpdate>;
} {
  const { subject, criteria, maxRuns, none } = spec;
  const onward = (state: State, added: readonly number[], points: readonly Point[]) => {
    if (!discoveryIsOver(added, maxRuns(state))) return 'find';
    return points.length === 0 ? none : 'score';
  };
  return {
    find: agentTask<State, PointUpdate, typeof findReply>('find', {
      profileHint: 'propose',
      instructions: stepText(findStep),
      input: (state) => ({
        subject: subject(state),
        criteria: criteria(state),
        run: state.added.length + 1,
      }),
      reply: {
        schema: findReply,
        judge: ({ candidates }, state, env) => {
          const { added } = state;
          const bare =
            spec.alwaysEvidence === true
              ? candidates.find(({ evidence }) => evidence.length === 0)
              : undefined;
          const path = pathProblem(candidates, env);
          if (path !== undefined) return Promise.resolve(refused('host-path', path));
          const problem =
            judgeCandidates(candidates, idsOf(criteria(state))).problem ??
            (bare === undefined ? undefined : `"${bare.title}" cites no evidence`);
          if (problem !== undefined) return Promise.resolve(refused('candidates', problem));
          return Promise.resolve(
            accepted(candidates.length === 0 ? { added: [...added, 0] } : { candidates }),
          );
        },
      },
      then: {
        targets: ['merge', 'find', 'score', none],
        route: ({ added }, state) =>
          added === undefined ? 'merge' : onward(state, added, state.points),
      },
    }),
    merge: agentTask<State, PointUpdate, typeof mergeReply>('merge', {
      profileHint: 'propose',
      instructions: stepText(mergeStep),
      input: ({ points, candidates }) => ({
        pool: points.map(({ id, kind, title, evidence }) => ({ id, kind, title, evidence })),
        candidates,
      }),
      reply: {
        schema: mergeReply,
        judge: ({ duplicates }, { points, candidates, added }) => {
          const merged = mergeCandidates(points, candidates, duplicates);
          return Promise.resolve(
            merged.problem === undefined
              ? accepted({
                  points: merged.value,
                  candidates: [],
                  added: [...added, merged.value.length - points.length],
                })
              : refused('duplicates', merged.problem),
          );
        },
      },
      then: {
        targets: ['find', 'score', none],
        route: ({ added = [], points = [] }, state) => onward(state, added, points),
      },
    }),
    score: agentTask<State, PointUpdate, typeof scoreReply>('score', {
      profileHint: 'score',
      instructions: stepText(scoreStep),
      input: (state) => ({
        subject: subject(state),
        criteria: criteria(state),
        points: state.points,
      }),
      reply: {
        schema: scoreReply,
        judge: ({ scores }, { points }, env) => {
          const path = pathProblem(scores, env);
          if (path !== undefined) return Promise.resolve(refused('host-path', path));
          const scored = scorePoints(points, scores);
          return Promise.resolve(
            scored.problem === undefined
              ? accepted({ points: scored.value })
              : refused('scores', scored.problem),
          );
        },
      },
      then: 'settle',
    }),
    settle: runTask<State, PointUpdate>('settle', {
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
export function verifyTask<State extends PointState>(
  spec: PointSubject<State> & {
    readonly digest: (state: State) => string;
    readonly rounds: number;
    readonly redo: string;
    readonly done: string;
  },
): GraphTask<State, PointUpdate | Partial<PuniState>> {
  const { subject, criteria, digest, rounds, redo, done } = spec;
  return agentTask<State, PointUpdate, typeof verifyReply>('verify', {
    profileHint: 'score',
    instructions: stepText(verifyStep),
    input: (state) => ({
      subject: subject(state),
      criteria: criteria(state),
      points: state.points.filter((point) => isUndone(point, digest(state))),
      known: state.points.map(({ title }) => title),
    }),
    reply: {
      schema: verifyReply,
      judge: (reply, state, env) => {
        const path = pathProblem(reply, env);
        if (path !== undefined) return Promise.resolve(refused('host-path', path));
        const verified = verifyPoints(state.points, digest(state), reply, idsOf(criteria(state)));
        return Promise.resolve(
          verified.problem === undefined
            ? accepted({ points: verified.value })
            : refused('checks', verified.problem),
        );
      },
    },
    then: {
      targets: [redo, done],
      route: ({ points = [] }, state) =>
        points.some((point) => isUndone(point, digest(state))) && state.passes < rounds
          ? redo
          : done,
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

/** The settling settings the input `resolve` asks for, none when it is off. */
export function settleSettingsOf(
  inputs: Readonly<Record<string, string>>,
): SettleSettings | undefined {
  const resolve = readResolve(inputs);
  return resolve === 'off' ? undefined : { ...defaultSettleSettings, resolve };
}

/** Whether the owner still has points to decide in a run that resolves its points. */
export function waitsForOwner({ puniInputs, points }: PointState): boolean {
  return readResolve(puniInputs) !== 'off' && points.some(needsOwner);
}

/** The node `resolve`: the owner decides points, over as many tickets as they like, until none needs them; then `done`. */
export function resolveTask<State extends PointState>(
  done: string,
): GraphTask<State, PointUpdate | Partial<PuniState>> {
  return agentTask<State, PointUpdate, typeof resolveReply>('resolve', {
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
