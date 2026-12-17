import type {
  PuniDomainClaimBody,
  PuniJoinPolicyBody,
  PuniJoinPolicyRequest,
  PuniJoinRequestBody,
  PuniMembershipBody,
  PuniSelectionBody,
  PuniSessionPolicyBody,
} from '@puni-monorepo/user-platform-contracts';
import { authClient } from '../../auth-client';
import { describeRefusal, type PuniAuthAnswer } from '../sign-in/ask-auth';

export type PuniRole = PuniMembershipBody['role'];

export interface PuniOrganizationListed {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
}

export interface PuniMemberListed {
  readonly id: string;
  readonly userId: string;
  readonly role: PuniRole;
  readonly user: { readonly email: string; readonly name: string };
}

export interface PuniInvitationListed {
  readonly id: string;
  readonly organizationId: string;
  readonly email: string;
  readonly role: PuniRole;
  readonly status: string;
  readonly organizationName?: string;
}

type PuniMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

interface PuniAsked {
  /** better-auth's plugins answer under its base path; auth's own routes at the origin's root. */
  readonly answeredBy: 'plugin' | 'own route';
  readonly body?: object;
  readonly query?: Readonly<Record<string, string>>;
}

async function askAuthRoute<Body>(
  method: PuniMethod,
  path: string,
  { answeredBy, body, query }: PuniAsked,
): Promise<PuniAuthAnswer<Body>> {
  const { data: answered, error } = await authClient.$fetch<Body>(path, {
    method,
    ...(answeredBy === 'own route' && { baseURL: window.location.origin }),
    ...(body !== undefined && { body }),
    ...(query !== undefined && { query }),
  });
  return error === null ? { body: answered } : { refusal: describeRefusal(error) };
}

const ofOrganization = (organization: string, rest = '') =>
  `/organizations/${encodeURIComponent(organization)}${rest}`;
const plugin = { answeredBy: 'plugin' } as const;
const ownRoute = { answeredBy: 'own route' } as const;

export const organizationsOfSession = () =>
  askAuthRoute<readonly PuniOrganizationListed[]>('GET', '/organization/list', plugin);

export const invitationsToSession = () =>
  askAuthRoute<readonly PuniInvitationListed[]>(
    'GET',
    '/organization/list-user-invitations',
    plugin,
  );

export const membersOf = (organization: string) =>
  askAuthRoute<{ readonly members: readonly PuniMemberListed[] }>(
    'GET',
    '/organization/list-members',
    { ...plugin, query: { organizationId: organization } },
  );

export const invitationsOf = (organization: string) =>
  askAuthRoute<readonly PuniInvitationListed[]>('GET', '/organization/list-invitations', {
    ...plugin,
    query: { organizationId: organization },
  });

export const openJoinRequestsOf = (organization: string) =>
  askAuthRoute<readonly PuniJoinRequestBody[]>(
    'GET',
    ofOrganization(organization, '/join-requests'),
    ownRoute,
  );

export const sessionPolicyOf = (organization: string) =>
  askAuthRoute<PuniSessionPolicyBody>(
    'GET',
    ofOrganization(organization, '/session-policy'),
    ownRoute,
  );

export const createOrganization = (asked: { readonly name: string; readonly slug: string }) =>
  askAuthRoute<{ readonly organization: string }>('POST', '/organizations', {
    ...ownRoute,
    body: asked,
  });

export const selectOrganization = (organization: string) =>
  askAuthRoute<PuniSelectionBody>('POST', ofOrganization(organization, '/selection'), ownRoute);

export const inviteMember = (
  organization: string,
  asked: { readonly email: string; readonly role: PuniRole },
) =>
  askAuthRoute<PuniInvitationListed>('POST', '/organization/invite-member', {
    ...plugin,
    body: { ...asked, organizationId: organization },
  });

export const cancelInvitation = (invitation: string) =>
  askAuthRoute<unknown>('POST', '/organization/cancel-invitation', {
    ...plugin,
    body: { invitationId: invitation },
  });

export const acceptInvitation = ({ id, organizationId }: PuniInvitationListed) =>
  askAuthRoute<PuniMembershipBody>(
    'POST',
    ofOrganization(organizationId, `/invitations/${encodeURIComponent(id)}/acceptance`),
    ownRoute,
  );

export const changeMemberRole = (organization: string, person: string, role: PuniRole) =>
  askAuthRoute<PuniMembershipBody>(
    'PATCH',
    ofOrganization(organization, `/members/${encodeURIComponent(person)}`),
    { ...ownRoute, body: { role } },
  );

export const removeMember = (organization: string, person: string) =>
  askAuthRoute<unknown>(
    'DELETE',
    ofOrganization(organization, `/members/${encodeURIComponent(person)}`),
    ownRoute,
  );

export const leaveOrganization = (organization: string) =>
  askAuthRoute<unknown>('POST', ofOrganization(organization, '/leave'), ownRoute);

export const claimDomain = (organization: string, domain: string) =>
  askAuthRoute<PuniDomainClaimBody>('POST', ofOrganization(organization, '/domains'), {
    ...ownRoute,
    body: { domain },
  });

export const verifyDomain = (organization: string, domain: string) =>
  askAuthRoute<PuniDomainClaimBody>(
    'POST',
    ofOrganization(organization, `/domains/${encodeURIComponent(domain)}/verification`),
    ownRoute,
  );

export const setJoinPolicy = (organization: string, domain: string, rule: PuniJoinPolicyRequest) =>
  askAuthRoute<PuniJoinPolicyBody>(
    'PUT',
    ofOrganization(organization, `/domains/${encodeURIComponent(domain)}/join-policy`),
    { ...ownRoute, body: rule },
  );

export const requestToJoin = (organization: string) =>
  askAuthRoute<PuniJoinRequestBody>(
    'POST',
    ofOrganization(organization, '/join-requests'),
    ownRoute,
  );

export const decideJoinRequest = (
  organization: string,
  request: string,
  decision: 'approval' | 'refusal',
) =>
  askAuthRoute<PuniJoinRequestBody>(
    'POST',
    ofOrganization(organization, `/join-requests/${encodeURIComponent(request)}/${decision}`),
    ownRoute,
  );

export const setSessionPolicy = (organization: string, policy: PuniSessionPolicyBody) =>
  askAuthRoute<PuniSessionPolicyBody>('PUT', ofOrganization(organization, '/session-policy'), {
    ...ownRoute,
    body: policy,
  });
