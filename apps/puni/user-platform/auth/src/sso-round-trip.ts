import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { type } from 'arktype';
import { APIError, type BetterAuthOptions } from 'better-auth';
import type { PuniNamedErrorBody } from '@puni-monorepo/user-platform-contracts';
import type { PuniLinkReturn } from '@puni-monorepo/user-platform-identity';

/** A sign-in that auth starts for a link intent, with what the SSO plugin makes for it. */
interface StartingLink {
  readonly intent: string;
  relayState?: string;
  authnRequest?: string;
}

interface AnsweredRequest {
  readonly headers: Headers;
  /** The relay state in the cookie the plugin signed for this browser. */
  ownRelayState?: string;
  /** The link that the checked SAML response answers. */
  linkAnswered?: Pick<PuniLinkReturn, 'intent' | 'authnRequest' | 'isStartingBrowser'>;
  /** The connection the resolver let somebody in through. */
  connection?: string;
  /** The person the resolver let that connection's identity be linked to. */
  linkedPerson?: string | undefined;
  /** The sign-in counter as the request found it, or as it was once the request had cleaned. */
  signInNumber?: number | undefined;
  signInAccount?: { readonly providerId: string; readonly accountId: string };
  /** Where Microsoft did not say it verified the address it gave. */
  isEmailUnvouched?: boolean;
}

const startingLink = new AsyncLocalStorage<StartingLink>();
const answeredRequest = new AsyncLocalStorage<AnsweredRequest>();

/**
 * Runs `start`, which starts an SSO sign-in, so that the sign-in carries `intent` back to the
 * resolver, and returns the SAML AuthnRequest it began with, if it did.
 */
export async function startWithIntent<T>(intent: string, start: () => Promise<T>) {
  const link: StartingLink = { intent };
  const started = await startingLink.run(link, start);
  return { started, authnRequest: link.authnRequest };
}

export function intentStarting(): string | undefined {
  return startingLink.getStore()?.intent;
}

/** Answers `request` so that the resolver, which the SSO plugin gives no request, knows its browser. */
export function answerBrowser(
  request: Request,
  answer: (request: Request) => Promise<Response>,
): Promise<Response> {
  return answeredRequest.run({ headers: request.headers }, () => answer(request));
}

/**
 * Runs `work`, which calls better-auth for a request of auth's own routes, so that its hooks keep
 * `signInNumber`, the one the request read before, and read none again.
 */
export function answerOwnRoute<T>(
  { headers, signInNumber }: { readonly headers: Headers; readonly signInNumber: number },
  work: () => Promise<T>,
): Promise<T> {
  return answeredRequest.run({ headers, signInNumber }, work);
}

/** The request being answered for a browser, on which what is learnt of its sign-in is kept. */
export function requestAnswered(): AnsweredRequest | undefined {
  return answeredRequest.getStore();
}

const json = type('string.json.parse');
const relayStateRecord = json.to({ oauthState: 'string' });
const authnRequestRecord = json.to({
  id: 'string',
  'puniLink?': { intent: 'string', relayState: 'string' },
});

interface VerificationRow {
  readonly identifier: string;
  readonly value: string;
}

/** Names the row as the plugin does, hashed, since a browser may write the values of other rows. */
function readAuthnRequest({ identifier, value }: VerificationRow) {
  const record = authnRequestRecord(value);
  if (record instanceof type.errors) return undefined;
  const named = createHash('sha256').update(`saml-authn-request:${record.id}`).digest('base64url');
  return named === identifier ? record : undefined;
}

/**
 * Carries a link intent through SAML. The plugin gives neither its relay state nor its resolver
 * anything of auth's, but it keeps each AuthnRequest it sends as a verification, and spends that one
 * only for a response whose signature and times it has checked. So the intent rides in that row, and
 * `judgeReturn` is asked before the row is spent.
 */
export function samlRoundTripHooks(
  judgeReturn: (
    returned: Omit<PuniLinkReturn, 'browserSession'>,
    headers: Headers,
  ) => Promise<PuniNamedErrorBody | undefined>,
) {
  return {
    create: {
      before(row: VerificationRow) {
        const link = startingLink.getStore();
        if (link === undefined) return Promise.resolve();
        const relayState = relayStateRecord(row.value);
        if (!(relayState instanceof type.errors)) link.relayState = relayState.oauthState;
        const request = readAuthnRequest(row);
        if (request === undefined || link.relayState === undefined) return Promise.resolve();
        link.authnRequest = request.id;
        const puniLink = { intent: link.intent, relayState: link.relayState };
        const value = JSON.stringify({ ...JSON.parse(row.value), puniLink });
        // eslint-disable-next-line id-denylist -- better-auth's hooks name the row so
        return Promise.resolve({ data: { value } });
      },
    },
    delete: {
      async before(row: VerificationRow) {
        const request = answeredRequest.getStore();
        const answered = readAuthnRequest(row);
        if (request === undefined || answered?.puniLink === undefined) return;
        const { intent, relayState } = answered.puniLink;
        const isStartingBrowser = request.ownRelayState === relayState;
        request.linkAnswered = { intent, authnRequest: answered.id, isStartingBrowser };
        const refusal = await judgeReturn(request.linkAnswered, request.headers);
        if (refusal === undefined) return;
        // The plugin redirects to the page for errors only with one of this status.
        const { error: code, error_description: message } = refusal;
        throw new APIError('BAD_REQUEST', { code, message });
      },
    },
  } satisfies NonNullable<BetterAuthOptions['databaseHooks']>['verification'];
}
