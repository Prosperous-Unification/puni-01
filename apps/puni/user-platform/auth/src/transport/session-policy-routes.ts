import { Elysia } from 'elysia';
import {
  type PuniSessionPolicyBody,
  readSessionPolicyRequest,
} from '@puni-monorepo/user-platform-contracts';
import { type PuniOrRefusal, type PuniSignedIn, readJson, readSignedIn, refuse } from './signed-in';

type PuniPolicyAnswer = Promise<PuniOrRefusal<{ readonly policy: PuniSessionPolicyBody }>>;

export interface PuniSessionPolicyRequests {
  readonly readSession: (headers: Headers) => Promise<PuniSignedIn | undefined>;
  readonly isTrusted: (address: string) => Promise<boolean>;
  readonly sessionPolicyShownTo: (signedIn: PuniSignedIn, organization: string) => PuniPolicyAnswer;
  readonly setSessionPolicy: (
    signedIn: PuniSignedIn,
    asked: { readonly organization: string; readonly policy: PuniSessionPolicyBody },
  ) => PuniPolicyAnswer;
}

/** Auth's routes of an organization's session policy, which bounds the self grants of its sessions. */
export function createSessionPolicyRoutes(requests: PuniSessionPolicyRequests) {
  const answer = async (request: Request, ask: (signedIn: PuniSignedIn) => PuniPolicyAnswer) => {
    const reading = await readSignedIn(request, requests);
    if ('refusal' in reading) return refuse(reading.refusal);
    const answered = await ask(reading.signedIn);
    return 'refusal' in answered ? refuse(answered.refusal) : Response.json(answered.policy);
  };
  const path = '/organizations/:organization/session-policy';
  return new Elysia()
    .get(path, ({ request, params: { organization } }) =>
      answer(request, (signedIn) => requests.sessionPolicyShownTo(signedIn, organization)),
    )
    .put(
      path,
      ({ request, params: { organization } }) =>
        answer(request, async (signedIn) => {
          const { value, problem } = readSessionPolicyRequest(await readJson(request));
          if (value === undefined) {
            return { refusal: { error: 'invalid-request', error_description: problem } };
          }
          return requests.setSessionPolicy(signedIn, { organization, policy: value });
        }),
      { parse: 'none' },
    );
}
