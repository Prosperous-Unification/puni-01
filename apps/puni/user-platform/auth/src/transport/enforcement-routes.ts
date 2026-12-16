import { Elysia } from 'elysia';
import {
  type PuniNamedErrorBody,
  type PuniRecoveryBody,
  type PuniRecoveryRequest,
  type PuniRolloutBody,
  readRecoveryConfirmation,
  readRecoveryRequest,
} from '@puni-monorepo/user-platform-contracts';
import { type PuniOrRefusal, type PuniSignedIn, readJson, readSignedIn, refuse } from './signed-in';

type PuniRolloutAnswer = Promise<PuniOrRefusal<{ readonly rollout: PuniRolloutBody }>>;

export interface PuniEnforcementRequests {
  readonly readSession: (headers: Headers) => Promise<PuniSignedIn | undefined>;
  readonly isTrusted: (address: string) => Promise<boolean>;
  readonly turnOnEnforcement: (signedIn: PuniSignedIn, organization: string) => PuniRolloutAnswer;
  readonly turnOffEnforcement: (signedIn: PuniSignedIn, organization: string) => PuniRolloutAnswer;
  /** Signs the owner in by their passkey and mails the link that confirms; the session's cookies. */
  readonly startRecovery: (
    asked: { readonly organization: string } & PuniRecoveryRequest,
    headers: Headers,
  ) => Promise<
    | { readonly cookies: readonly string[] }
    | { readonly refusal: PuniNamedErrorBody; readonly status?: number }
  >;
  readonly confirmRecovery: (
    signedIn: PuniSignedIn,
    asked: { readonly organization: string; readonly token: string },
  ) => Promise<PuniOrRefusal<{ readonly recovery: PuniRecoveryBody }>>;
}

const invalid = (problem: string) =>
  refuse({ error: 'invalid-request', error_description: problem });

/** The route that turns enforced SSO on and off, which an owner's open recovery may ask. */
export const enforcementRoute = '/organizations/:organization/enforcement';

/** Begins an owner's recovery: a sign-in, which any session may ask for. */
export const recoveryRoute = '/organizations/:organization/recovery';

export const recoveryConfirmationRoute = `${recoveryRoute}/confirmation`;

/** Auth's routes that turn enforced SSO on and off, and an owner's recovery under it. */
export function createEnforcementRoutes(requests: PuniEnforcementRequests) {
  // The origin and the session go first, so that a foreign page learns nothing from the body's check.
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
  const ofRollout = ({ rollout }: { readonly rollout: PuniRolloutBody }) => rollout;
  return new Elysia()
    .post(
      enforcementRoute,
      ({ request, params: { organization } }) =>
        answer(
          request,
          (signedIn) => requests.turnOnEnforcement(signedIn, organization),
          ofRollout,
        ),
      { parse: 'none' },
    )
    .delete(
      enforcementRoute,
      ({ request, params: { organization } }) =>
        answer(
          request,
          (signedIn) => requests.turnOffEnforcement(signedIn, organization),
          ofRollout,
        ),
      { parse: 'none' },
    )
    .post(
      recoveryRoute,
      async ({ request, params: { organization } }) => {
        // A sign-in: no session is asked, but the origin is, as better-auth asks it of its own.
        const origin = request.headers.get('origin');
        if (origin === null || !(await requests.isTrusted(origin))) {
          const reason = "the request's origin is none of auth's own";
          return refuse({ error: 'untrusted-origin', error_description: reason });
        }
        const read = readRecoveryRequest(await readJson(request));
        if (read.value === undefined) return invalid(read.problem);
        const { response } = read.value;
        const started = await requests.startRecovery({ organization, response }, request.headers);
        if ('refusal' in started) return refuse(started.refusal, started.status);
        const answered = Response.json({ organization, confirmation: 'mailed' }, { status: 202 });
        for (const cookie of started.cookies) answered.headers.append('set-cookie', cookie);
        return answered;
      },
      { parse: 'none' },
    )
    .post(
      recoveryConfirmationRoute,
      ({ request, params: { organization } }) =>
        answer(
          request,
          async (signedIn) => {
            const read = readRecoveryConfirmation(await readJson(request));
            if (read.value === undefined) {
              return { refusal: { error: 'invalid-request', error_description: read.problem } };
            }
            return requests.confirmRecovery(signedIn, { organization, token: read.value.token });
          },
          ({ recovery: body }) => body,
        ),
      { parse: 'none' },
    );
}
