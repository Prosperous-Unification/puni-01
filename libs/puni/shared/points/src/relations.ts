import type { PuniWorkflowPoint } from './point';

/**
 * What a change to the point a relation names does to the point that holds it: `reopen` withdraws
 * its resolution and scores it again, `review` flags it for its owner with its resolution kept, and
 * `order` only puts it after the other when its owner is asked.
 */
export type PuniPointRelationEffect = 'reopen' | 'review' | 'order';

/** The kinds of relation a point may hold to another, in the order they are listed: see {@link relationKinds}. */
export const relationKindNames = [
  'assumes',
  'refines',
  'conflicts',
  'informs',
  'precedes',
] as const;

/** A kind of relation: see {@link relationKinds}. */
export type PuniPointRelationKind = (typeof relationKindNames)[number];

/**
 * The kinds of relation a point may hold to another, each with its effect and whether it names
 * an option on each end:
 * - `assumes`: it holds only while the other's `option` is the one chosen;
 * - `refines`: it narrows what the other decided;
 * - `conflicts`: its `option` and the other's `toOption` cannot both be chosen;
 * - `informs`: the other is evidence for it;
 * - `precedes`: the other is asked first.
 */
export const relationKinds = {
  assumes: { effect: 'reopen', option: 'required', toOption: 'none' },
  refines: { effect: 'review', option: 'optional', toOption: 'none' },
  conflicts: { effect: 'review', option: 'required', toOption: 'required' },
  informs: { effect: 'review', option: 'none', toOption: 'none' },
  precedes: { effect: 'order', option: 'none', toOption: 'none' },
} as const satisfies Record<
  PuniPointRelationKind,
  {
    readonly effect: PuniPointRelationEffect;
    readonly option: 'required' | 'optional' | 'none';
    readonly toOption: 'required' | 'none';
  }
>;

/**
 * A relation a point holds to the point `to`. `option` is the option of `to` it names (for
 * `assumes` and `refines`), `toOption` the option of `to` a `conflicts` names while `option` is
 * the holder's own; `why` says what the relation rests on.
 */
export interface PuniPointRelation {
  readonly kind: PuniPointRelationKind;
  readonly to: string;
  readonly option?: string | undefined;
  readonly toOption?: string | undefined;
  readonly why: string;
}

/** The relations of `point`: those it holds, then each of its older `assumes` as an `assumes` relation. */
export function relationsOf(
  point: Pick<PuniWorkflowPoint, 'relations' | 'assumes'>,
): readonly PuniPointRelation[] {
  const { relations = [], assumes = [] } = point;
  const legacy = assumes
    .filter(
      ({ point: to, option }) =>
        !relations.some((one) => one.kind === 'assumes' && one.to === to && one.option === option),
    )
    .map(({ point: to, option }): PuniPointRelation => ({ kind: 'assumes', to, option, why: '' }));
  return [...relations, ...legacy];
}

/**
 * Why the relations `points` hold do not hold together, one line each: a relation names a point or
 * an option that is not there, or misses or adds an option its kind does not take. The older
 * `assumes` of a point are judged where they are kept, not here.
 */
export function relationProblems(points: readonly PuniWorkflowPoint[]): readonly string[] {
  const byId = new Map(points.map((point) => [point.id, point]));
  return points.flatMap((point) =>
    (point.relations ?? []).flatMap(({ kind, to, option, toOption }) => {
      const where = `the ${kind} relation of ${point.id} to ${to}`;
      const target = byId.get(to);
      if (target === undefined) return [`${where} names a point that is not in the plan`];
      if (to === point.id) return [`${where} names the point itself`];
      const shape = relationKinds[kind];
      const problems: string[] = [];
      // `conflicts` names its own option in `option` and the other's in `toOption`.
      const ownOption = kind === 'conflicts' ? option : undefined;
      const targetOption = kind === 'conflicts' ? toOption : option;
      if (shape.option === 'required' && option === undefined) {
        problems.push(`${where} needs an option`);
      }
      if (shape.option === 'none' && option !== undefined) {
        problems.push(`${where} takes no option`);
      }
      if (shape.toOption === 'required' && toOption === undefined) {
        problems.push(`${where} needs the other point's option`);
      }
      if (shape.toOption === 'none' && toOption !== undefined) {
        problems.push(`${where} takes no option of the other point`);
      }
      if (targetOption !== undefined && !target.options.some(({ id }) => id === targetOption)) {
        problems.push(`${where} names ${targetOption}, which ${to} does not offer`);
      }
      if (ownOption !== undefined && !point.options.some(({ id }) => id === ownOption)) {
        problems.push(`${where} names ${ownOption}, which ${point.id} does not offer`);
      }
      return problems;
    }),
  );
}

/** A point a change reaches: how, and through which relation of which point. */
export interface PuniReachedPoint {
  readonly id: string;
  readonly effect: 'reopen' | 'review';
  /** The point whose change reached it, and the relation it holds to that point. */
  readonly from: string;
  readonly kind: PuniPointRelationKind;
}

/**
 * Whether a relation that names `option` of a point is touched when that point's chosen option goes
 * from `before` to `after` (see `standingOf`): a relation naming no option is touched by any change, one naming an
 * option only when that option stops or starts being the one chosen. `after` undefined means the
 * point's resolution is withdrawn.
 */
function isTouched(
  option: string | undefined,
  before: string | undefined,
  after: string | undefined,
): boolean {
  if (before === after) return false;
  return option === undefined || (before === option) !== (after === option);
}

/**
 * Where `point` stands: the option it chose, `#` and the outcome of a resolution that chose none,
 * or `undefined` while it has none. No option id starts with `#`.
 */
function standingOf(point: PuniWorkflowPoint | undefined): string | undefined {
  const resolution = point?.resolution;
  if (resolution === undefined) return undefined;
  return resolution.outcome === 'chosen' && resolution.option !== undefined
    ? resolution.option
    : `#${resolution.outcome}`;
}

/**
 * The points that a change to the point `id` reaches among `points`, each once, in the order they
 * are reached. The change makes `option` the chosen one, or, with no `option`, withdraws the
 * point's resolution. A point holding a `reopen` relation the change touches is reopened, and its
 * own withdrawn resolution reaches further, so reopening is followed to its end; a point holding a
 * `review` relation is flagged, which reaches no further; an `order` relation reaches nothing. A
 * point reopened by one path is not also listed as flagged.
 */
export function affectedBy(
  points: readonly PuniWorkflowPoint[],
  id: string,
  option?: string,
): readonly PuniReachedPoint[] {
  const byId = new Map(points.map((point) => [point.id, point]));
  const reached = new Map<string, PuniReachedPoint>();
  const queue: {
    readonly id: string;
    readonly before: string | undefined;
    readonly after: string | undefined;
  }[] = [{ id, before: standingOf(byId.get(id)), after: option }];
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    const { id: changed, before, after } = next;
    for (const holder of points) {
      if (holder.id === id) continue;
      for (const relation of relationsOf(holder)) {
        if (relation.to !== changed) continue;
        const { effect } = relationKinds[relation.kind];
        // `conflicts` names the changed point's option in `toOption`.
        const named = relation.kind === 'conflicts' ? relation.toOption : relation.option;
        if (effect === 'order' || !isTouched(named, before, after)) continue;
        const known = reached.get(holder.id);
        if (known?.effect === 'reopen' || (known !== undefined && effect === 'review')) continue;
        reached.set(holder.id, { id: holder.id, effect, from: changed, kind: relation.kind });
        if (effect === 'reopen') {
          queue.push({ id: holder.id, before: standingOf(holder), after: undefined });
        }
      }
    }
  }
  return [...reached.values()];
}

/**
 * `after`, the points once some of `before` were decided anew, with what those decisions reach (see
 * {@link affectedBy}): each point reached through a `reopen` relation loses its resolution and says
 * why it is open again; each reached through a `review` relation is returned in `flagged`, its
 * resolution kept, for its owner to look at again. A point decided in the same change keeps that
 * decision and is neither reopened nor flagged.
 */
export function followChanges(
  before: readonly PuniWorkflowPoint[],
  after: readonly PuniWorkflowPoint[],
): {
  readonly points: readonly PuniWorkflowPoint[];
  readonly flagged: readonly PuniReachedPoint[];
} {
  const byId = new Map(before.map((point) => [point.id, point]));
  const changed = after.filter((point) => standingOf(point) !== standingOf(byId.get(point.id)));
  const decided = new Set(changed.map(({ id }) => id));
  const reached = changed
    .flatMap(({ id }) => affectedBy(before, id, standingOf(after.find((one) => one.id === id))))
    .filter(({ id }) => !decided.has(id));
  const reopened = new Map(
    reached.filter(({ effect }) => effect === 'reopen').map((one) => [one.id, one]),
  );
  const flagged = reached.filter(
    ({ id, effect }, at) =>
      effect === 'review' &&
      !reopened.has(id) &&
      reached.findIndex((one) => one.id === id && one.effect === 'review') === at,
  );
  const points = after.map((point): PuniWorkflowPoint => {
    const why = reopened.get(point.id);
    if (why === undefined || point.resolution === undefined) return point;
    return {
      ...point,
      resolution: undefined,
      verification: undefined,
      reopened: `${why.from} was decided anew, which it ${why.kind}`,
    };
  });
  return { points, flagged };
}

/** A change the owner makes to the relations of `points`: see {@link editRelations}. */
export interface PuniPointRelationEdits {
  /** Relations to add, each to the point `point`. */
  readonly relate?: readonly (PuniPointRelation & { readonly point: string })[] | undefined;
  /** Relations to take away: the one of `kind` that the point `point` holds to `to`. */
  readonly unrelate?:
    | readonly {
        readonly point: string;
        readonly kind: PuniPointRelationKind;
        readonly to: string;
      }[]
    | undefined;
}

/**
 * `points` with `edits` made to their relations, or what is wrong with them: a relation added that
 * the point already holds, one taken away that it does not, or one that names a point or an option
 * not there (see {@link relationProblems}). An older `assumes` is taken away as its relation is.
 */
export function editRelations(
  points: readonly PuniWorkflowPoint[],
  { relate = [], unrelate = [] }: PuniPointRelationEdits,
): { readonly points: readonly PuniWorkflowPoint[] } | { readonly problem: string } {
  const same = (one: PuniPointRelation, kind: PuniPointRelationKind, to: string) =>
    one.kind === kind && one.to === to;
  const edited = new Map(points.map((point) => [point.id, point]));
  for (const { point: id, kind, to } of unrelate) {
    const point = edited.get(id);
    if (point === undefined) return { problem: `there is no point ${id}` };
    if (!relationsOf(point).some((one) => same(one, kind, to))) {
      return { problem: `${id} holds no ${kind} relation to ${to}` };
    }
    edited.set(id, {
      ...point,
      relations: relationsOf(point).filter((one) => !same(one, kind, to)),
      assumes: undefined,
    });
  }
  for (const { point: id, ...relation } of relate) {
    const point = edited.get(id);
    if (point === undefined) return { problem: `there is no point ${id}` };
    if (relationsOf(point).some((one) => same(one, relation.kind, relation.to))) {
      return { problem: `${id} already holds the ${relation.kind} relation to ${relation.to}` };
    }
    edited.set(id, { ...point, relations: [...relationsOf(point), relation], assumes: undefined });
  }
  const changed = points.map((point) => edited.get(point.id) ?? point);
  const problems = relationProblems(changed);
  return problems.length > 0 ? { problem: problems.join('; ') } : { points: changed };
}
