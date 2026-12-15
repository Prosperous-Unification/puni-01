import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';
import { permissionsOfScopes, type PuniPermission } from './catalogue';
import { grantKindOf, type PuniGrant, type PuniGrantKinds } from './grant';
import { commonTargets, organizationTargetOf, type PuniTarget } from './targets';

export interface PuniAccessContext {
  readonly grant: PuniGrant;
  /** From the grant's parent to the root; empty for a grant without a parent. */
  readonly ancestors: readonly PuniGrant[];
  /** What the role of the grant's person permits in the grant's organization now. */
  readonly rolePermissions: readonly PuniPermission[];
  /** Where absent, `grantKinds`. */
  readonly kinds?: PuniGrantKinds | undefined;
}

export interface PuniEffectiveGrant {
  readonly permissions: readonly PuniPermission[];
  readonly targets: readonly PuniTarget[];
}

/**
 * An ancestor left out would widen the grant, so a chain with a gap is a problem. A parent of
 * another organization or person cannot widen it, but is a broken chain all the same.
 */
function findChainBreak(chain: readonly PuniGrant[]): string | undefined {
  for (const [index, child] of chain.entries()) {
    const parent = chain[index + 1];
    if (child.parent !== parent?.id) {
      return `the chain breaks at ${child.id}: its parent is ${child.parent ?? 'none'}, but ${parent?.id ?? 'none'} follows`;
    }
    if (parent === undefined) continue;
    if (parent.organization !== child.organization) {
      return `the chain breaks at ${child.id}: its parent ${parent.id} is of the organization ${parent.organization}, not ${child.organization}`;
    }
    if (parent.person !== child.person) {
      return `the chain breaks at ${child.id}: its parent ${parent.id} is of another person, ${parent.person}, not ${child.person}`;
    }
  }
  return undefined;
}

/**
 * What the grant permits: the person's role, cut by the grant and by each of its ancestors. It does
 * not judge whether they are live, which takes a clock and the session.
 */
export function effectiveGrantOf(
  context: PuniAccessContext,
): PuniValueOrProblem<PuniEffectiveGrant> {
  const chain = [context.grant, ...context.ancestors];
  const broken = findChainBreak(chain);
  if (broken !== undefined) return { problem: broken };
  const organization = organizationTargetOf(context.grant.organization);
  if (organization.problem !== undefined) return organization;

  let permissions = context.rolePermissions;
  let targets: readonly PuniTarget[] = [organization.value];
  for (const link of chain) {
    const kind = grantKindOf(link.kind, context.kinds);
    if (kind.problem !== undefined) return kind;
    if (kind.value.authority === 'role') continue;
    const scoped = permissionsOfScopes(link.scopes);
    if (scoped.problem !== undefined) return scoped;
    permissions = permissions.filter((permission) => scoped.value.includes(permission));
    targets = commonTargets(targets, link.targets);
  }
  return { value: { permissions, targets } };
}
