import { Elysia } from 'elysia';
import {
  type PuniConsentAnswerBody,
  readConsentChoiceRequest,
} from '@puni-monorepo/user-platform-contracts';
import { type PuniOrRefusal, type PuniSignedIn, readJson, readSignedIn, refuse } from './signed-in';

type PuniConsentChoiceAsked = Exclude<
  ReturnType<typeof readConsentChoiceRequest>['value'],
  undefined
>;

export interface PuniConsentChoiceRequests {
  readonly readSession: (headers: Headers) => Promise<PuniSignedIn | undefined>;
  readonly isTrusted: (address: string) => Promise<boolean>;
  readonly chooseConsent: (
    signedIn: PuniSignedIn,
    organization: string,
    asked: PuniConsentChoiceAsked,
  ) => Promise<PuniOrRefusal<{ readonly answer: PuniConsentAnswerBody }>>;
}

/** The consent page's answer to one signed authorize request, for one organization. */
export function createConsentRoutes(requests: PuniConsentChoiceRequests) {
  return new Elysia().post(
    '/organizations/:organization/consent-choices',
    async ({ request, params: { organization } }) => {
      const reading = await readSignedIn(request, requests);
      if ('refusal' in reading) return refuse(reading.refusal);
      const { value, problem } = readConsentChoiceRequest(await readJson(request));
      if (value === undefined)
        return refuse({ error: 'invalid-request', error_description: problem });
      const answer = await requests.chooseConsent(reading.signedIn, organization, value);
      return 'refusal' in answer ? refuse(answer.refusal) : Response.json(answer.answer);
    },
    { parse: 'none' },
  );
}
