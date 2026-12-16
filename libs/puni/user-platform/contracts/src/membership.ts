import { type } from 'arktype';
import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';
import { accessCatalogue, type PuniOrganizationRole } from '@puni-monorepo/user-platform-domain';
import type { PuniNamedErrorBody } from './named-error';
import { problemOf } from './problem-text';

const role = type('string').narrow(
  (named, context): named is PuniOrganizationRole =>
    Object.hasOwn(accessCatalogue.roles, named) || context.mustBe('a role of the catalogue'),
);

/** What an owner or admin sends to change a member's role. */
const memberRoleRequest = type({ '+': 'delete', role });

type PuniMemberRoleRequest = typeof memberRoleRequest.infer;

export function readMemberRoleRequest(
  received: unknown,
): PuniValueOrProblem<PuniMemberRoleRequest> {
  const request = memberRoleRequest(received);
  return request instanceof type.errors ? { problem: problemOf(request) } : { value: request };
}

/** What a person sends to make an organization, of which they become the owner. */
const organizationRequest = type({ '+': 'delete', name: 'string > 0', slug: 'string > 0' });

export function readOrganizationRequest(
  received: unknown,
): PuniValueOrProblem<typeof organizationRequest.infer> {
  const request = organizationRequest(received);
  return request instanceof type.errors ? { problem: problemOf(request) } : { value: request };
}

export interface PuniMembershipBody {
  readonly organization: string;
  readonly person: string;
  readonly role: PuniOrganizationRole;
}

/** The self grant a selection answers, which lives no longer than its session. */
export interface PuniSelectionBody {
  readonly grant: string;
  readonly organization: string;
  readonly expiresAt: string;
  /** The gateway's 5-minute token of the self grant; absent where auth names no gateway. */
  readonly selfToken?: { readonly token: string; readonly expiresIn: number };
}

/** Of a request whose session is gone, or ended under way. */
export const sessionEnded: PuniNamedErrorBody = {
  error: 'session-required',
  error_description: 'the session has ended',
};
