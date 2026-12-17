import { Elysia } from 'elysia';
import {
  type PuniMembershipBody,
  type PuniNamedErrorBody,
  type PuniSelectionBody,
  readMemberRoleRequest,
  readOrganizationRequest,
} from '@puni-monorepo/user-platform-contracts';
import type { PuniMembershipChange } from '@puni-monorepo/user-platform-organizations';
import { type PuniOrRefusal, type PuniSignedIn, readJson, readSignedIn, refuse } from './signed-in';

export interface PuniMembershipRequests {
  readonly readSession: (headers: Headers) => Promise<PuniSignedIn | undefined>;
  readonly isTrusted: (address: string) => Promise<boolean>;
  readonly selectOrganization: (
    signedIn: PuniSignedIn,
    organization: string,
  ) => Promise<PuniOrRefusal<{ readonly selection: PuniSelectionBody }>>;
  /** The id of the organization the plugin made, or its refusal and status. */
  readonly createOrganization: (
    signedIn: PuniSignedIn,
    asked: { readonly name: string; readonly slug: string },
  ) => Promise<
    | { readonly organization: string }
    | { readonly refusal: PuniNamedErrorBody; readonly status?: number }
  >;
  readonly changeMembership: (
    change: PuniMembershipChange,
  ) => Promise<PuniOrRefusal<{ readonly membership: PuniMembershipBody | undefined }>>;
}

type PuniChangeOfRoute = Exclude<PuniMembershipChange, { readonly kind: 'join' }>;
type PuniChangeAsked = PuniChangeOfRoute extends infer Change
  ? Change extends PuniChangeOfRoute
    ? Omit<Change, 'by'>
    : never
  : never;

/** A change that its route has read whole, or the reason it is refused. */
type PuniReadChange = () => Promise<PuniOrRefusal<{ readonly change: PuniChangeAsked }>>;

const asking =
  (change: PuniChangeAsked): PuniReadChange =>
  () =>
    Promise.resolve({ change });

/** Auth's own routes of membership and selection, in place of the organization plugin's. */
export function createMembershipRoutes(requests: PuniMembershipRequests) {
  // The origin and session go first, so that a foreign page learns nothing from the body's check.
  const answerChange = async (request: Request, readChange: PuniReadChange) => {
    const reading = await readSignedIn(request, requests);
    if ('refusal' in reading) return refuse(reading.refusal);
    const asked = await readChange();
    if ('refusal' in asked) return refuse(asked.refusal);
    const { person, session } = reading.signedIn;
    const answer = await requests.changeMembership({ ...asked.change, by: { person, session } });
    if ('refusal' in answer) return refuse(answer.refusal);
    return answer.membership === undefined
      ? new Response(null, { status: 204 })
      : Response.json(answer.membership);
  };
  return new Elysia()
    .post(
      '/organizations',
      async ({ request }) => {
        const reading = await readSignedIn(request, requests);
        if ('refusal' in reading) return refuse(reading.refusal);
        const { value, problem } = readOrganizationRequest(await readJson(request));
        if (value === undefined) {
          return refuse({ error: 'invalid-request', error_description: problem });
        }
        const answer = await requests.createOrganization(reading.signedIn, value);
        if ('refusal' in answer) return refuse(answer.refusal, answer.status);
        return Response.json(answer, { status: 201 });
      },
      { parse: 'none' },
    )
    .post(
      '/organizations/:organization/selection',
      async ({ request, params: { organization } }) => {
        const reading = await readSignedIn(request, requests);
        if ('refusal' in reading) return refuse(reading.refusal);
        const answer = await requests.selectOrganization(reading.signedIn, organization);
        if ('refusal' in answer) return refuse(answer.refusal);
        // It may carry a self token, which no cache keeps.
        return Response.json(answer.selection, { headers: { 'cache-control': 'no-store' } });
      },
      { parse: 'none' },
    )
    .post(
      '/organizations/:organization/invitations/:invitation/acceptance',
      ({ request, params: { organization, invitation } }) =>
        answerChange(request, asking({ kind: 'accept-invitation', organization, invitation })),
      { parse: 'none' },
    )
    .patch(
      '/organizations/:organization/members/:person',
      ({ request, params: { organization, person } }) =>
        answerChange(request, async () => {
          const { value, problem } = readMemberRoleRequest(await readJson(request));
          if (value === undefined) {
            return { refusal: { error: 'invalid-request', error_description: problem } };
          }
          return { change: { kind: 'change-role', organization, person, ...value } };
        }),
      { parse: 'none' },
    )
    .delete(
      '/organizations/:organization/members/:person',
      ({ request, params: { organization, person } }) =>
        answerChange(request, asking({ kind: 'remove', organization, person })),
      { parse: 'none' },
    )
    .post(
      '/organizations/:organization/leave',
      ({ request, params: { organization } }) =>
        answerChange(request, asking({ kind: 'leave', organization })),
      { parse: 'none' },
    )
    .delete(
      '/organizations/:organization',
      ({ request, params: { organization } }) =>
        answerChange(request, asking({ kind: 'delete-organization', organization })),
      { parse: 'none' },
    );
}
