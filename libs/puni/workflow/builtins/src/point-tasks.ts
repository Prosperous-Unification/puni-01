import { Annotation } from '@langchain/langgraph';
import {
  discoveryIsOver,
  findReply,
  isUndone,
  judgeCandidates,
  mergeCandidates,
  mergeReply,
  type Point,
  type PointCandidate,
  scorePoints,
  scoreReply,
  settlePoints,
  type SettleSettings,
  verifyPoints,
  verifyReply,
} from '@puni-monorepo/shared-points';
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
  readonly criteria: readonly PointCriterion[];
}

const accepted = (update: PointUpdate): ReplyVerdict<PointUpdate> => ({ kind: 'accepted', update });
const refused = (reason: string): ReplyVerdict<PointUpdate> => ({ kind: 'refused', reason });
const idsOf = (criteria: readonly PointCriterion[]) => criteria.map(({ id }) => id);

/**
 * The nodes `find`, `merge`, `score` and `settle`: independent discovery runs until one after the
 * first adds nothing or `maxRuns` is reached, each run's candidates merged into the points, then
 * an independent scorer, then the settling rules, unless `settings` answers none. A discovery that finds no point goes to `none`.
 * The workflow enters at `find` and draws the edge out of `settle`.
 */
export function findingTasks<State extends PointState>(
  spec: PointSubject<State> & {
    readonly maxRuns: number;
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
  const onward = (added: readonly number[], points: readonly Point[]) => {
    if (!discoveryIsOver(added, maxRuns)) return 'find';
    return points.length === 0 ? none : 'score';
  };
  return {
    find: agentTask<State, PointUpdate, typeof findReply>('find', {
      profileHint: 'propose',
      instructions: stepText(findStep),
      input: (state) => ({ subject: subject(state), criteria, run: state.added.length + 1 }),
      reply: {
        schema: findReply,
        judge: ({ candidates }, { added }) => {
          const judged = judgeCandidates(candidates, idsOf(criteria));
          if (judged.problem !== undefined) return Promise.resolve(refused(judged.problem));
          return Promise.resolve(
            accepted(candidates.length === 0 ? { added: [...added, 0] } : { candidates }),
          );
        },
      },
      then: {
        targets: ['merge', 'find', 'score', none],
        route: ({ added }, { points }) => (added === undefined ? 'merge' : onward(added, points)),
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
              : refused(merged.problem),
          );
        },
      },
      then: {
        targets: ['find', 'score', none],
        route: ({ added = [], points = [] }) => onward(added, points),
      },
    }),
    score: agentTask<State, PointUpdate, typeof scoreReply>('score', {
      profileHint: 'score',
      instructions: stepText(scoreStep),
      input: (state) => ({ subject: subject(state), criteria, points: state.points }),
      reply: {
        schema: scoreReply,
        judge: ({ scores }, { points }) => {
          const scored = scorePoints(points, scores);
          return Promise.resolve(
            scored.problem === undefined
              ? accepted({ points: scored.value })
              : refused(scored.problem),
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
      criteria,
      points: state.points.filter((point) => isUndone(point, digest(state))),
    }),
    reply: {
      schema: verifyReply,
      judge: (reply, state) => {
        const verified = verifyPoints(state.points, digest(state), reply, idsOf(criteria));
        return Promise.resolve(
          verified.problem === undefined
            ? accepted({ points: verified.value })
            : refused(verified.problem),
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
