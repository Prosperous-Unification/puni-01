import { Elysia } from 'elysia';
import {
  type PuniDelegationBody,
  type PuniDelegationRevokedBody,
  readGrantId,
} from '@puni-monorepo/user-platform-contracts';
import { type PuniOrRefusal, type PuniSignedIn, readSignedIn, refuse } from './signed-in';

type PuniGrantIdOf = PuniDelegationBody['id'];

export interface PuniDelegationRequests {
  readonly readSession: (headers: Headers) => Promise<PuniSignedIn | undefined>;
  readonly isTrusted: (address: string) => Promise<boolean>;
  readonly delegationsOf: (signedIn: PuniSignedIn) => Promise<readonly PuniDelegationBody[]>;
  readonly organizationDelegationsOf: (
    signedIn: PuniSignedIn,
    organization: string,
  ) => Promise<PuniOrRefusal<{ readonly delegations: readonly PuniDelegationBody[] }>>;
  readonly revokeDelegation: (
    signedIn: PuniSignedIn,
    asked: { readonly organization: string; readonly delegation: PuniGrantIdOf },
  ) => Promise<PuniOrRefusal<{ readonly answer: PuniDelegationRevokedBody }>>;
}

const notFound = {
  error: 'delegation-not-found',
  error_description: 'no delegation has the id',
};

/**
 * A person's own delegations in every organization, an organization's to its owners and admins,
 * and the revocation of one, with all below it.
 */
export function createDelegationRoutes(requests: PuniDelegationRequests) {
  return new Elysia()
    .get('/delegations', async ({ request }) => {
      const reading = await readSignedIn(request, requests);
      if ('refusal' in reading) return refuse(reading.refusal);
      return Response.json(await requests.delegationsOf(reading.signedIn));
    })
    .get(
      '/organizations/:organization/delegations',
      async ({ request, params: { organization } }) => {
        const reading = await readSignedIn(request, requests);
        if ('refusal' in reading) return refuse(reading.refusal);
        const answer = await requests.organizationDelegationsOf(reading.signedIn, organization);
        return 'refusal' in answer ? refuse(answer.refusal) : Response.json(answer.delegations);
      },
    )
    .post(
      '/organizations/:organization/delegations/:delegation/revocation',
      async ({ request, params: { organization, delegation } }) => {
        const reading = await readSignedIn(request, requests);
        if ('refusal' in reading) return refuse(reading.refusal);
        const id = readGrantId(delegation).value;
        if (id === undefined) return refuse(notFound);
        const answer = await requests.revokeDelegation(reading.signedIn, {
          organization,
          delegation: id,
        });
        return 'refusal' in answer ? refuse(answer.refusal) : Response.json(answer.answer);
      },
      { parse: 'none' },
    );
}
