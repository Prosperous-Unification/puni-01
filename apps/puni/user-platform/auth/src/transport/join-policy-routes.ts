import { Elysia } from 'elysia';
import {
  type PuniJoinPolicyBody,
  type PuniJoinPolicyRequest,
  type PuniJoinRequestBody,
  readJoinPolicyRequest,
} from '@puni-monorepo/user-platform-contracts';
import { type PuniOrRefusal, type PuniSignedIn, readJson, readSignedIn, refuse } from './signed-in';

type PuniRequestAnswer = Promise<PuniOrRefusal<{ readonly request: PuniJoinRequestBody }>>;

export interface PuniJoinPolicyRequests {
  readonly readSession: (headers: Headers) => Promise<PuniSignedIn | undefined>;
  readonly isTrusted: (address: string) => Promise<boolean>;
  readonly setJoinPolicy: (
    signedIn: PuniSignedIn,
    asked: {
      readonly organization: string;
      readonly domain: string;
      readonly rule: PuniJoinPolicyRequest;
    },
  ) => Promise<PuniOrRefusal<{ readonly policy: PuniJoinPolicyBody }>>;
  readonly requestToJoin: (signedIn: PuniSignedIn, organization: string) => PuniRequestAnswer;
  readonly openJoinRequestsOf: (
    signedIn: PuniSignedIn,
    organization: string,
  ) => Promise<PuniOrRefusal<{ readonly requests: readonly PuniJoinRequestBody[] }>>;
  readonly decideJoinRequest: (
    signedIn: PuniSignedIn,
    asked: {
      readonly organization: string;
      readonly request: string;
      readonly decision: 'approved' | 'refused';
    },
  ) => PuniRequestAnswer;
}

/** Auth's routes of an organization's join policies and of the requests to join it. */
export function createJoinPolicyRoutes(requests: PuniJoinPolicyRequests) {
  // The origin and session go first, so that a foreign page learns nothing from the body's check.
  const answer = async <Answer extends object>(
    request: Request,
    ask: (signedIn: PuniSignedIn) => Promise<PuniOrRefusal<Answer>>,
    bodyOf: (answered: Answer) => unknown,
  ) => {
    const reading = await readSignedIn(request, requests);
    if ('refusal' in reading) return refuse(reading.refusal);
    const answered = await ask(reading.signedIn);
    return 'refusal' in answered ? refuse(answered.refusal) : Response.json(bodyOf(answered));
  };
  const decide =
    (decision: 'approved' | 'refused') =>
    ({
      request,
      params: { organization, request: id },
    }: {
      readonly request: Request;
      readonly params: { readonly organization: string; readonly request: string };
    }) =>
      answer(
        request,
        (signedIn) => requests.decideJoinRequest(signedIn, { organization, request: id, decision }),
        (answered) => answered.request,
      );
  return new Elysia()
    .put(
      '/organizations/:organization/domains/:domain/join-policy',
      ({ request, params: { organization, domain } }) =>
        answer(
          request,
          async (signedIn) => {
            const { value, problem } = readJoinPolicyRequest(await readJson(request));
            if (value === undefined) {
              return { refusal: { error: 'invalid-request', error_description: problem } };
            }
            return requests.setJoinPolicy(signedIn, { organization, domain, rule: value });
          },
          (answered) => answered.policy,
        ),
      { parse: 'none' },
    )
    .post(
      '/organizations/:organization/join-requests',
      ({ request, params: { organization } }) =>
        answer(
          request,
          (signedIn) => requests.requestToJoin(signedIn, organization),
          (answered) => answered.request,
        ),
      { parse: 'none' },
    )
    .get('/organizations/:organization/join-requests', ({ request, params: { organization } }) =>
      answer(
        request,
        (signedIn) => requests.openJoinRequestsOf(signedIn, organization),
        (answered) => answered.requests,
      ),
    )
    .post('/organizations/:organization/join-requests/:request/approval', decide('approved'), {
      parse: 'none',
    })
    .post('/organizations/:organization/join-requests/:request/refusal', decide('refused'), {
      parse: 'none',
    });
}
