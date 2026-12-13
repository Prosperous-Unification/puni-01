import type { PuniPermission } from './catalogue';
import { effectiveGrantOf, type PuniAccessContext } from './effective-grant';
import type { PuniGrantId } from './grant';
import { isTargetOfOrganization, isTargetWithin, type PuniTarget } from './targets';

export type PuniDecision =
  | { readonly outcome: 'allowed'; readonly via: readonly PuniGrantId[] }
  | { readonly outcome: 'refused'; readonly reason: string }
  | { readonly outcome: 'not_found' }
  | { readonly outcome: 'approval_required' };

interface PuniApprovalEvidence {
  readonly approval: string;
}

type PuniDecide = (
  context: PuniAccessContext,
  permission: PuniPermission,
  target: PuniTarget,
  evidence?: PuniApprovalEvidence,
) => PuniDecision;

/**
 * Whether the grant permits `permission` on `target`. A target of another organization is
 * `not_found`, so an answer never says that it exists. `approval_required` and `evidence` are
 * reserved, so that approvals later change no caller: nothing returns the one or reads the other.
 * A revoked or expired grant is judged like a live one: check that it is live first.
 */
export const decide: PuniDecide = (context, permission, target) => {
  const effective = effectiveGrantOf(context);
  if (effective.problem !== undefined) return { outcome: 'refused', reason: effective.problem };
  if (!isTargetOfOrganization(target, context.grant.organization)) return { outcome: 'not_found' };

  const { permissions, targets } = effective.value;
  if (!permissions.includes(permission)) {
    return { outcome: 'refused', reason: `the grant lacks the permission ${permission}` };
  }
  if (!targets.some((container) => isTargetWithin(target, container))) {
    return { outcome: 'refused', reason: `the grant does not cover the target ${target}` };
  }
  return { outcome: 'allowed', via: [context.grant, ...context.ancestors].map(({ id }) => id) };
};
