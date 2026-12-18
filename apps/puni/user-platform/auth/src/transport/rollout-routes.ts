import { Elysia } from 'elysia';
import {
  type PuniLinkPromptBody,
  type PuniRolloutBody,
  type PuniRolloutMove,
  type PuniSsoLinkRequest,
  readGraceDateRequest,
  readReauthenticationRequest,
  readRolloutMove,
  readSsoLinkRequest,
} from '@puni-monorepo/user-platform-contracts';
import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';
import { connectionOf, limitedResponseOf } from './http-app';
import { type PuniOrRefusal, type PuniSignedIn, readJson, readSignedIn, refuse } from './signed-in';

type PuniRolloutAnswer = Promise<PuniOrRefusal<{ readonly rollout: PuniRolloutBody }>>;

export interface PuniRolloutRequests {
  readonly readSession: (headers: Headers) => Promise<PuniSignedIn | undefined>;
  readonly isTrusted: (address: string) => Promise<boolean>;
  readonly rolloutOf: (signedIn: PuniSignedIn, organization: string) => PuniRolloutAnswer;
  readonly moveRollout: (
    signedIn: PuniSignedIn,
    asked: PuniRolloutMove & { readonly organization: string },
  ) => PuniRolloutAnswer;
  readonly setGraceDate: (
    signedIn: PuniSignedIn,
    asked: { readonly organization: string; readonly graceDate: Date | undefined },
  ) => PuniRolloutAnswer;
  readonly linkPromptsOf: (signedIn: PuniSignedIn) => Promise<readonly PuniLinkPromptBody[]>;
  readonly postponeLinkPrompt: (
    signedIn: PuniSignedIn,
    organization: string,
  ) => Promise<PuniOrRefusal<{ readonly postponedAt: Date }>>;
  /** Answers the provider's sign-in page and the cookies that bind the sign-in to the browser. */
  readonly startPromptedLink: (
    signedIn: PuniSignedIn,
    asked: PuniSsoLinkRequest & { readonly organization: string },
  ) => Promise<PuniOrRefusal<{ readonly url: string; readonly cookies: readonly string[] }>>;
  readonly reauthenticate: (
    signedIn: PuniSignedIn,
    asked: { readonly password: string; readonly ip: string },
  ) => Promise<
    PuniOrRefusal<{ readonly reauthenticatedAt: Date }> | { readonly retryAfterSeconds: number }
  >;
}

/** The headers as auth judges them and the client's IP, of a request and the address it came from. */
type PuniCallerJudge = (
  headers: Headers,
  connection: string | undefined,
) => { readonly headers: Headers; readonly ip: string };

const invalid = (problem: string) =>
  refuse({ error: 'invalid-request', error_description: problem });

const rolloutRoute = '/organizations/:organization/rollout';
const graceDateRoute = `${rolloutRoute}/grace-date`;

/** The routes of an organization's rollout settings, which an owner's open recovery may ask. */
export const rolloutSettingRoutes = [rolloutRoute, graceDateRoute];

/** Auth's routes of the guided SSO rollout, of the link prompts it makes, and of re-authentication. */
export function createRolloutRoutes(requests: PuniRolloutRequests, judgeCaller: PuniCallerJudge) {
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
  const answerBody = <Body, Answer extends object>(
    request: Request,
    readBody: (received: unknown) => PuniValueOrProblem<Body>,
    ask: (signedIn: PuniSignedIn, body: Body) => Promise<PuniOrRefusal<Answer>>,
    bodyOf: (answered: Answer) => unknown,
  ) =>
    answer(
      request,
      async (signedIn) => {
        const read = readBody(await readJson(request));
        if (read.problem !== undefined) {
          return { refusal: { error: 'invalid-request', error_description: read.problem } };
        }
        return ask(signedIn, read.value);
      },
      bodyOf,
    );
  const ofRollout = ({ rollout: body }: { readonly rollout: PuniRolloutBody }) => body;
  return new Elysia()
    .get(rolloutRoute, ({ request, params: { organization } }) =>
      answer(request, (signedIn) => requests.rolloutOf(signedIn, organization), ofRollout),
    )
    .put(
      rolloutRoute,
      ({ request, params: { organization } }) =>
        answerBody(
          request,
          readRolloutMove,
          (signedIn, { state }) => requests.moveRollout(signedIn, { organization, state }),
          ofRollout,
        ),
      { parse: 'none' },
    )
    .put(
      graceDateRoute,
      ({ request, params: { organization } }) =>
        answerBody(
          request,
          readGraceDateRequest,
          (signedIn, { graceDate }) =>
            requests.setGraceDate(signedIn, { organization, graceDate: graceDate ?? undefined }),
          ofRollout,
        ),
      { parse: 'none' },
    )
    .get('/link-prompts', ({ request }) =>
      answer(
        request,
        async (signedIn) => ({ prompts: await requests.linkPromptsOf(signedIn) }),
        ({ prompts }) => prompts,
      ),
    )
    .post(
      '/organizations/:organization/link-prompt/postponement',
      ({ request, params: { organization } }) =>
        answer(
          request,
          (signedIn) => requests.postponeLinkPrompt(signedIn, organization),
          ({ postponedAt }) => ({ organization, postponedAt: postponedAt.toISOString() }),
        ),
      { parse: 'none' },
    )
    .post(
      '/organizations/:organization/link-prompt/links',
      async ({ request, params: { organization } }) => {
        const reading = await readSignedIn(request, requests);
        if ('refusal' in reading) return refuse(reading.refusal);
        const read = readSsoLinkRequest(await readJson(request));
        if (read.value === undefined) return invalid(read.problem);
        for (const [name, address] of Object.entries(read.value)) {
          if (!(await requests.isTrusted(address))) {
            return invalid(`${name} leads to none of auth's own origins`);
          }
        }
        const started = await requests.startPromptedLink(reading.signedIn, {
          ...read.value,
          organization,
        });
        if ('refusal' in started) return refuse(started.refusal);
        const response = Response.json({ url: started.url });
        for (const cookie of started.cookies) response.headers.append('set-cookie', cookie);
        return response;
      },
      { parse: 'none' },
    )
    .post(
      '/reauthentication',
      async ({ request, server }) => {
        const reading = await readSignedIn(request, requests);
        if ('refusal' in reading) return refuse(reading.refusal);
        const read = readReauthenticationRequest(await readJson(request));
        if (read.value === undefined) return invalid(read.problem);
        const { ip } = judgeCaller(request.headers, connectionOf(request, server));
        const answered = await requests.reauthenticate(reading.signedIn, {
          password: read.value.password,
          ip,
        });
        if ('retryAfterSeconds' in answered) return limitedResponseOf(answered.retryAfterSeconds);
        if ('refusal' in answered) return refuse(answered.refusal);
        return Response.json({ reauthenticatedAt: answered.reauthenticatedAt.toISOString() });
      },
      { parse: 'none' },
    );
}
