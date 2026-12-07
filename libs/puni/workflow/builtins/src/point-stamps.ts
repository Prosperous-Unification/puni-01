import { type PuniWorkflowPoint, withStatuses } from '@puni-monorepo/shared-points';

/**
 * The points of `state` once `update` is taken in the round the run stamps next, `S<n>` after its
 * `rounds`, where any of them changes: a point new to the run is `addedIn` that round, a resolution
 * the round made is of it, and each point's `status` is that of the draft whose digest is `draft`.
 * A resolution a step made with no reply, as `delegate` does, names no round.
 */
export function stampedPoints(
  state: { readonly points: readonly PuniWorkflowPoint[]; readonly rounds: readonly unknown[] },
  update: { readonly points?: readonly PuniWorkflowPoint[] | undefined },
  draft: string,
): { readonly points?: readonly PuniWorkflowPoint[] } {
  const round = `S${String(state.rounds.length + 1)}`;
  const known = new Set(state.points.map(({ id }) => id));
  const before = update.points ?? state.points;
  const stamped = before.map((point) => {
    const { resolution } = point;
    const added = known.has(point.id) || point.addedIn !== undefined ? {} : { addedIn: round };
    const made =
      resolution === undefined || resolution.round !== undefined || resolution.by === 'delegate'
        ? {}
        : { resolution: { ...resolution, round } };
    return Object.keys(added).length + Object.keys(made).length === 0
      ? point
      : { ...point, ...added, ...made };
  });
  const after = withStatuses(stamped, draft);
  return update.points === undefined && after.every((point, index) => point === before[index])
    ? {}
    : { points: after };
}
