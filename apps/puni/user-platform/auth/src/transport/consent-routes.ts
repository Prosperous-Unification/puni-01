import { Elysia } from 'elysia';
import {
  type PuniConsentAnswerBody,
  type PuniConsentOptionsBody,
  type PuniDcrSettingBody,
  readConsentChoiceRequest,
  readDcrSettingRequest,
} from '@puni-monorepo/user-platform-contracts';
import { type PuniOrRefusal, type PuniSignedIn, readJson, readSignedIn, refuse } from './signed-in';

type PuniConsentChoiceAsked = Exclude<
  ReturnType<typeof readConsentChoiceRequest>['value'],
  undefined
>;

/** The person's choice, the organizations and agents the picker offers, and the DCR setting. */
export interface PuniConsentChoiceRequests {
  readonly readSession: (headers: Headers) => Promise<PuniSignedIn | undefined>;
  readonly isTrusted: (address: string) => Promise<boolean>;
  readonly chooseConsent: (
    signedIn: PuniSignedIn,
    organization: string,
    asked: PuniConsentChoiceAsked,
  ) => Promise<PuniOrRefusal<{ readonly answer: PuniConsentAnswerBody }>>;
  readonly consentOptionsOf: (signedIn: PuniSignedIn) => Promise<PuniConsentOptionsBody>;
  readonly setDcrSetting: (
    signedIn: PuniSignedIn,
    asked: { readonly organization: string } & PuniDcrSettingBody,
  ) => Promise<PuniOrRefusal<{ readonly setting: PuniDcrSettingBody }>>;
}

/**
 * The consent page's organization picker and its answer to one signed authorize request, for one
 * organization, and the organization's DCR setting, which consent reads.
 */
export function createConsentRoutes(requests: PuniConsentChoiceRequests) {
  return new Elysia()
    .get('/consent-options', async ({ request }) => {
      const reading = await readSignedIn(request, requests);
      if ('refusal' in reading) return refuse(reading.refusal);
      return Response.json(await requests.consentOptionsOf(reading.signedIn));
    })
    .post(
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
    )
    .put(
      '/organizations/:organization/dcr-setting',
      async ({ request, params: { organization } }) => {
        const reading = await readSignedIn(request, requests);
        if ('refusal' in reading) return refuse(reading.refusal);
        const { value, problem } = readDcrSettingRequest(await readJson(request));
        if (value === undefined)
          return refuse({ error: 'invalid-request', error_description: problem });
        const answer = await requests.setDcrSetting(reading.signedIn, { organization, ...value });
        return 'refusal' in answer ? refuse(answer.refusal) : Response.json(answer.setting);
      },
      { parse: 'none' },
    );
}
