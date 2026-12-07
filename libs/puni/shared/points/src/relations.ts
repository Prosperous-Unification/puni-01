import type { PuniWorkflowPoint } from './point';

/**
 * `reopen` withdraws the resolution and scores it again, `review` flags it for its owner, `order` only
 * puts it after the other when its owner is asked.
 */
export type PuniPointRelationEffect = 'reopen' | 'review' | 'order';

export const relationKindNames = [
  'assumes',
  'refines',
  'conflicts',
  'informs',
  'precedes',
] as const;

export type PuniPointRelationKind = (typeof relationKindNames)[number];

/**
 * `assumes`: holds only while the other's `option` is chosen; `refines`: narrows what the other decided;
 * `conflicts`: its `option` and the other's `toOption` exclude each other; `informs`: the other is
 * evidence for it; `precedes`: the other is asked first.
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

/** `option` is of `to` for `assumes` and `refines`; for `conflicts` it is the holder's own and `toOption` is of `to`. */
export interface PuniPointRelation {
  readonly kind: PuniPointRelationKind;
  readonly to: string;
  readonly option?: string | undefined;
  readonly toOption?: string | undefined;
  readonly why: string;
}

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

export interface PuniReachedPoint {
  readonly id: string;
  readonly effect: 'reopen' | 'review';
  readonly from: string;
  readonly kind: PuniPointRelationKind;
}

/** A relation naming no option is touched by any change; one naming an option, when it stops or starts being chosen. */
function isTouched(
  option: string | undefined,
  before: string | undefined,
  after: string | undefined,
): boolean {
  if (before === after) return false;
  return option === undefined || (before === option) !== (after === option);
}

/** The chosen option, or `#` and the outcome of a resolution that chose none: no option id starts with `#`. */
function standingOf(point: PuniWorkflowPoint | undefined): string | undefined {
  const resolution = point?.resolution;
  if (resolution === undefined) return undefined;
  return resolution.outcome === 'chosen' && resolution.option !== undefined
    ? resolution.option
    : `#${resolution.outcome}`;
}

/** Reopening is followed to its end; a `review` flag reaches no further; `order` reaches nothing. */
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

/** A point decided in the same change keeps that decision and is neither reopened nor flagged. */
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

export interface PuniPointRelationEdits {
  readonly relate?: readonly (PuniPointRelation & { readonly point: string })[] | undefined;
  readonly unrelate?:
    | readonly {
        readonly point: string;
        readonly kind: PuniPointRelationKind;
        readonly to: string;
      }[]
    | undefined;
}

export function editedRelations(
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
