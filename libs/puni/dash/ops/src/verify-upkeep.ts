/**
 * The preview tasks that report upkeep, not drift: a change the apply makes on a node configured
 * just right, as time passes. base refreshes the package lists once they are an hour old, so a
 * node converged more than an hour ago previews that change. Verify notes them and does not count
 * them; a test keeps each name a task of its role. Names are as Ansible reports them, `role : task`.
 */
export const upkeepTasks: readonly string[] = [
  'base : Show that the apply refreshes the package lists, which are more than an hour old',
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
