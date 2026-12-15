import type { type } from 'arktype';

/** Without the values given, one of which may be a secret. */
export function problemOf(errors: InstanceType<typeof type.errors>): string {
  return [...errors]
    .map(({ path, expected }) => `${path.join('.')} must be ${expected}`)
    .join('; ');
}
