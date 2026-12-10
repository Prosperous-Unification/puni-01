import { describeValue, isRecord } from '@puni-monorepo/shared-checkout';

/** Whether a case id is `prefix` or starts with it and a dot. */
export function caseIdIn(id: string, prefix: string): boolean {
  return id === prefix || id.startsWith(`${prefix}.`);
}

/**
 * A case file's `roles`: each role's name, under `roles/`, to the ids or id prefixes of the cases
 * a change to it can break. Each prefix names some case of the file, and every case is some
 * role's; `refuse` throws, naming what is wrong.
 */
export function readRoles(
  value: unknown,
  cases: readonly { readonly id: string }[],
  refuse: (problem: string) => never,
): Readonly<Record<string, readonly string[]>> {
  if (!isRecord(value)) return refuse(`roles is ${describeValue(value)}; expected a mapping`);
  if (Object.keys(value).length === 0) refuse('roles names no role');
  const read: Record<string, readonly string[]> = {};
  for (const [role, prefixes] of Object.entries(value)) {
    if (!/^[a-z][a-z0-9_]*$/u.test(role)) refuse(`roles.${role} is not a role's name`);
    if (
      !Array.isArray(prefixes) ||
      prefixes.length === 0 ||
      !prefixes.every((prefix): prefix is string => typeof prefix === 'string')
    ) {
      return refuse(`roles.${role} is ${describeValue(prefixes)}; expected a list of case ids`);
    }
    for (const prefix of prefixes) {
      if (!cases.some((one) => caseIdIn(one.id, prefix)))
        refuse(`roles.${role} names ${prefix}, which is no case's id or id prefix`);
    }
    read[role] = prefixes;
  }
  const lists = Object.values(read);
  const orphan = cases.find((one) => !lists.some((list) => list.some((p) => caseIdIn(one.id, p))));
  if (orphan !== undefined) refuse(`roles names no role for ${orphan.id}`);
  return read;
}
