import { Elysia } from 'elysia';
import type {
  PuniDeviceDecisionBody,
  PuniDeviceRequestBody,
} from '@puni-monorepo/user-platform-contracts';
import { type PuniOrRefusal, type PuniSignedIn, readSignedIn, refuse } from './signed-in';

type PuniDecided = PuniOrRefusal<{ readonly decision: PuniDeviceDecisionBody }>;

export interface PuniDeviceRequests {
  readonly readSession: (headers: Headers) => Promise<PuniSignedIn | undefined>;
  readonly isTrusted: (address: string) => Promise<boolean>;
  readonly deviceRequestOf: (
    signedIn: PuniSignedIn,
    userCode: string,
  ) => Promise<PuniOrRefusal<{ readonly request: PuniDeviceRequestBody }>>;
  readonly approveDeviceRequest: (signedIn: PuniSignedIn, userCode: string) => Promise<PuniDecided>;
  readonly denyDeviceRequest: (signedIn: PuniSignedIn, userCode: string) => Promise<PuniDecided>;
}

const answerDecision = (decided: PuniDecided) =>
  'refusal' in decided ? refuse(decided.refusal) : Response.json(decided.decision);

/**
 * The device approval page's request, read by the user code the device shows, and its approval and
 * denial, which auth serves in place of the device plugin's.
 */
export function createDeviceRoutes(requests: PuniDeviceRequests) {
  return new Elysia()
    .get('/device-requests/:userCode', async ({ request, params: { userCode } }) => {
      const reading = await readSignedIn(request, requests);
      if ('refusal' in reading) return refuse(reading.refusal);
      const answer = await requests.deviceRequestOf(reading.signedIn, userCode);
      return 'refusal' in answer ? refuse(answer.refusal) : Response.json(answer.request);
    })
    .post(
      '/device-requests/:userCode/approval',
      async ({ request, params: { userCode } }) => {
        const reading = await readSignedIn(request, requests);
        if ('refusal' in reading) return refuse(reading.refusal);
        return answerDecision(await requests.approveDeviceRequest(reading.signedIn, userCode));
      },
      { parse: 'none' },
    )
    .post(
      '/device-requests/:userCode/denial',
      async ({ request, params: { userCode } }) => {
        const reading = await readSignedIn(request, requests);
        if ('refusal' in reading) return refuse(reading.refusal);
        return answerDecision(await requests.denyDeviceRequest(reading.signedIn, userCode));
      },
      { parse: 'none' },
    );
}
