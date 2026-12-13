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

/** An ancestor left out would widen the grant, so a chain with a gap is a problem. */
function findChainGap(chain: readonly PuniGrant[]): string | undefined {
  for (const [index, { id, parent }] of chain.entries()) {
    const next = chain[index + 1]?.id;
    if (parent !== next) {
      return `the chain breaks at ${id}: its parent is ${parent ?? 'none'}, but ${next ?? 'none'} follows`;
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
  const gap = findChainGap(chain);
  if (gap !== undefined) return { problem: gap };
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
