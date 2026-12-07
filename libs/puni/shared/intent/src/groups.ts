import type { PuniInspectionDocument, PuniRecordRef } from '@puni-monorepo/shared-records';

/**
 * The plans an intent of the inspection with `groups` replaces: those of the group with the id
 * `group`. One must be named when there is a group whose plans do not stay as they are, and only
 * such a group can be.
 */
export function replacedBy(
  { groups }: Pick<PuniInspectionDocument, 'groups'>,
  group: string | undefined,
): { readonly refs: readonly PuniRecordRef[] } | { readonly problem: string } {
  const open = groups.filter(({ keep }) => keep !== true);
  const ids = open.map(({ id }) => id).join(', ');
  if (group === undefined) {
    return open.length === 0
      ? { refs: [] }
      : { problem: `groups plans, so the input group must name one of ${ids}` };
  }
  const named = groups.find(({ id }) => id === group);
  if (named === undefined) {
    return { problem: `has no group ${group}${ids === '' ? '' : `, but ${ids}`}` };
  }
  return named.keep === true
    ? { problem: `keeps the plan of its group ${group} as it is, so no intent can replace it` }
    : { refs: named.sources };
}
