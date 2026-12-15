/**
 * Preview tasks of upkeep, not drift: time's change on a just-right node (base refreshes hour-old
 * package lists). Verify notes them uncounted; tests keep each its role's. Names: `role : task`.
 */
export const upkeepTasks: readonly string[] = [
  'base : Show that the apply refreshes the package lists, which are more than an hour old',
  // What an apply reports when it does refresh them: a test's second apply, if the first was long.
  'base : Refresh the package lists when they are more than an hour old',
];

/** A preview's changed tasks, split into drift, which fails verify, and upkeep, which does not. */
export function driftOf(changed: readonly string[]): {
  readonly drift: readonly string[];
  readonly upkeep: readonly string[];
} {
  return {
    drift: changed.filter((task) => !upkeepTasks.includes(task)),
    upkeep: changed.filter((task) => upkeepTasks.includes(task)),
  };
}
