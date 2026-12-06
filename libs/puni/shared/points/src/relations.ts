import type { Point } from './point';

/**
 * What a change to the point a relation names does to the point that holds it: `reopen` withdraws
 * its resolution and scores it again, `review` flags it for its owner with its resolution kept, and
 * `order` only puts it after the other when its owner is asked.
 */
export type RelationEffect = 'reopen' | 'review' | 'order';

/** The kinds of relation a point may hold to another, in the order they are listed: see {@link relationKinds}. */
export const relationKindNames = [
  'assumes',
  'refines',
  'conflicts',
  'informs',
  'precedes',
] as const;

/** A kind of relation: see {@link relationKinds}. */
export type RelationKind = (typeof relationKindNames)[number];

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
  RelationKind,
  {
    readonly effect: RelationEffect;
    readonly option: 'required' | 'optional' | 'none';
    readonly toOption: 'required' | 'none';
  }
>;

/**
 * A relation a point holds to the point `to`. `option` is the option of `to` it names (for
 * `assumes` and `refines`), `toOption` the option of `to` a `conflicts` names while `option` is
 * the holder's own; `why` says what the relation rests on.
 */
export interface PointRelation {
  readonly kind: RelationKind;
  readonly to: string;
  readonly option?: string | undefined;
  readonly toOption?: string | undefined;
  readonly why: string;
}

/** The relations of `point`: those it holds, then each of its older `assumes` as an `assumes` relation. */
export function relationsOf(point: Pick<Point, 'relations' | 'assumes'>): readonly PointRelation[] {
  const { relations = [], assumes = [] } = point;
  const legacy = assumes
    .filter(
      ({ point: to, option }) =>
        !relations.some((one) => one.kind === 'assumes' && one.to === to && one.option === option),
    )
    .map(({ point: to, option }): PointRelation => ({ kind: 'assumes', to, option, why: '' }));
  return [...relations, ...legacy];
}

/**
 * Why the relations `points` hold do not hold together, one line each: a relation names a point or
 * an option that is not there, or misses or adds an option its kind does not take. The older
 * `assumes` of a point are judged where they are kept, not here.
 */
export function relationProblems(points: readonly Point[]): readonly string[] {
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
