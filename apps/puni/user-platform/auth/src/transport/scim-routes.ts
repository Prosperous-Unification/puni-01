import { Elysia } from 'elysia';
import {
  type PuniScimConnectionBody,
  type PuniScimPairingRequest,
  type PuniScimTokenBody,
  readScimPairingRequest,
} from '@puni-monorepo/user-platform-contracts';
import { type PuniOrRefusal, type PuniSignedIn, readJson, readSignedIn, refuse } from './signed-in';

interface PuniConnectionKey {
  readonly organization: string;
  readonly connection: string;
}

export interface PuniScimConnectionRequests {
  readonly readSession: (headers: Headers) => Promise<PuniSignedIn | undefined>;
  readonly isTrusted: (address: string) => Promise<boolean>;
  readonly createConnection: (
    signedIn: PuniSignedIn,
    organization: string,
  ) => Promise<PuniOrRefusal<{ readonly issued: PuniScimTokenBody }>>;
  readonly listConnections: (
    signedIn: PuniSignedIn,
    organization: string,
  ) => Promise<PuniOrRefusal<{ readonly connections: readonly PuniScimConnectionBody[] }>>;
  readonly rotateCredential: (
    signedIn: PuniSignedIn,
    key: PuniConnectionKey,
  ) => Promise<PuniOrRefusal<{ readonly issued: PuniScimTokenBody }>>;
  readonly decommissionConnection: (
    signedIn: PuniSignedIn,
    key: PuniConnectionKey,
  ) => Promise<PuniOrRefusal<{ readonly state: 'decommissioning' | 'decommissioned' }>>;
  readonly pairConnection: (
    signedIn: PuniSignedIn,
    asked: PuniScimPairingRequest & {
      readonly organization: string;
      readonly ssoConnection: string;
    },
  ) => Promise<PuniOrRefusal<{ readonly paired: string }>>;
}

/** A token is answered once, and kept by no cache on the way. */
const issuedResponse = (issued: PuniScimTokenBody, status: number) =>
  Response.json(issued, { status, headers: { 'cache-control': 'no-store' } });

/** Auth's routes of an organization's SCIM connections, for its owners and admins. */
export function createScimRoutes(requests: PuniScimConnectionRequests) {
  // The origin and session go first, so that a foreign page learns nothing from the body's check.
  const answer = async <Answer extends object>(
    request: Request,
    ask: (signedIn: PuniSignedIn) => Promise<PuniOrRefusal<Answer>>,
    respond: (answered: Answer) => Response,
  ) => {
    const reading = await readSignedIn(request, requests);
    if ('refusal' in reading) return refuse(reading.refusal);
    const answered = await ask(reading.signedIn);
    return 'refusal' in answered ? refuse(answered.refusal) : respond(answered);
  };
  const connections = '/organizations/:organization/scim-connections';
  return new Elysia()
    .post(
      connections,
      ({ request, params: { organization } }) =>
        answer(
          request,
          (signedIn) => requests.createConnection(signedIn, organization),
          ({ issued }) => issuedResponse(issued, 201),
        ),
      { parse: 'none' },
    )
    .get(connections, ({ request, params: { organization } }) =>
      answer(
        request,
        (signedIn) => requests.listConnections(signedIn, organization),
        (answered) => Response.json(answered.connections),
      ),
    )
    .post(
      `${connections}/:connection/rotation`,
      ({ request, params }) =>
        answer(
          request,
          (signedIn) => requests.rotateCredential(signedIn, params),
          ({ issued }) => issuedResponse(issued, 200),
        ),
      { parse: 'none' },
    )
    .delete(
      `${connections}/:connection`,
      ({ request, params }) =>
        answer(
          request,
          (signedIn) => requests.decommissionConnection(signedIn, params),
          ({ state }) => Response.json({ id: params.connection, state }),
        ),
      { parse: 'none' },
    )
    .put(
      '/organizations/:organization/sso-connections/:connection/scim-pairing',
      ({ request, params: { organization, connection } }) =>
        answer(
          request,
          async (signedIn) => {
            const { value, problem } = readScimPairingRequest(await readJson(request));
            if (value === undefined) {
              return { refusal: { error: 'invalid-request', error_description: problem } };
            }
            const asked = { ...value, organization, ssoConnection: connection };
            return requests.pairConnection(signedIn, asked);
          },
          ({ paired }) => Response.json({ connection: paired }),
        ),
      { parse: 'none' },
    );
}
