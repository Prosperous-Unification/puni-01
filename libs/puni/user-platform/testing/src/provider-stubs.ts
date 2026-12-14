import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { PuniProviderStubRefused } from './failures';
import { addFetchLayer } from './fetch-layers';

/** A person's account at a provider, which knows them by `id` whatever else changes. */
interface ProviderAccount {
  readonly id: number;
  readonly name: string;
  readonly email: string;
  readonly emailVerified: boolean;
}

interface Approval {
  readonly account: ProviderAccount;
  readonly clientId: string;
  readonly redirectUri: string;
  readonly nonce: string | undefined;
  readonly codeChallenge: string | undefined;
}

interface ProviderProtocol {
  readonly hosts: readonly string[];
  readonly authorization: RegExp;
  readonly token: RegExp;
  readonly keys?: RegExp;
  claimsOf?(account: ProviderAccount): Readonly<Record<string, unknown>>;
  /** What the provider's API says of the account at `path`, where it has that path. */
  accountAt?(account: ProviderAccount, path: string): unknown;
}

const microsoftTenant = '11111111-2222-4333-8444-555555555555';

const protocols = {
  google: {
    hosts: ['accounts.google.com', 'oauth2.googleapis.com', 'www.googleapis.com'],
    authorization: /^https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth$/u,
    token: /^https:\/\/oauth2\.googleapis\.com\/token$/u,
    keys: /^https:\/\/www\.googleapis\.com\/oauth2\/v3\/certs$/u,
    claimsOf: ({ id, name, email, emailVerified }) => ({
      iss: 'https://accounts.google.com',
      sub: String(id),
      name,
      email,
      email_verified: emailVerified,
    }),
  },
  github: {
    hosts: ['github.com', 'api.github.com'],
    authorization: /^https:\/\/github\.com\/login\/oauth\/authorize$/u,
    token: /^https:\/\/github\.com\/login\/oauth\/access_token$/u,
    accountAt({ id, name, email, emailVerified }, path) {
      if (path === '/user') return { id, login: `person-${String(id)}`, name, email: null };
      if (path !== '/user/emails') return undefined;
      return [{ email, primary: true, verified: emailVerified, visibility: 'private' }];
    },
  },
  microsoft: {
    hosts: ['login.microsoftonline.com', 'graph.microsoft.com'],
    authorization: /^https:\/\/login\.microsoftonline\.com\/[^/]+\/oauth2\/v2\.0\/authorize$/u,
    token: /^https:\/\/login\.microsoftonline\.com\/[^/]+\/oauth2\/v2\.0\/token$/u,
    keys: /^https:\/\/login\.microsoftonline\.com\/[^/]+\/discovery\/v2\.0\/keys$/u,
    claimsOf: ({ id, name, email, emailVerified }) => ({
      iss: `https://login.microsoftonline.com/${microsoftTenant}/v2.0`,
      tid: microsoftTenant,
      sub: `subject-${String(id)}`,
      oid: `00000000-0000-4000-8000-${String(id).padStart(12, '0')}`,
      name,
      email,
      // Microsoft vouches for an address only by these optional claims.
      verified_primary_email: emailVerified ? [email] : [],
    }),
  },
} as const satisfies Record<string, ProviderProtocol>;

type ProviderName = keyof typeof protocols;

const encodedJson = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

/** A key pair of its own for each stub, made when a token is first signed or checked. */
function createTokenSigner() {
  const keyId = randomUUID();
  let made: ReturnType<typeof makeKeys> | undefined;
  const makeKeys = () => generateKeyPairSync('rsa', { modulusLength: 2048 });
  return {
    signedToken(claims: Readonly<Record<string, unknown>>): string {
      made ??= makeKeys();
      const text = `${encodedJson({ alg: 'RS256', typ: 'JWT', kid: keyId })}.${encodedJson(claims)}`;
      return `${text}.${sign('sha256', Buffer.from(text), made.privateKey).toString('base64url')}`;
    },
    publicKeys() {
      made ??= makeKeys();
      const key = made.publicKey.export({ format: 'jwk' });
      return { keys: [{ ...key, kid: keyId, use: 'sig', alg: 'RS256' }] };
    },
  };
}

const lifetimeSeconds = 3600;

function createProviderStub(provider: ProviderName) {
  const protocol: ProviderProtocol = protocols[provider];
  const refuse = (reason: string) => new PuniProviderStubRefused({ details: { provider, reason } });
  const signer = createTokenSigner();
  const approvals = new Map<string, Approval>();
  const accounts = new Map<string, ProviderAccount>();

  /** Spends the code and names what is wrong with the exchange, if anything. */
  const redeem = (form: URLSearchParams, authorization: string | null): Approval | string => {
    const code = form.get('code') ?? '';
    const approval = approvals.get(code);
    approvals.delete(code);
    if (form.get('grant_type') !== 'authorization_code') return 'unsupported_grant_type';
    if (approval === undefined) return 'the code is unknown or spent';
    const { clientId, redirectUri, codeChallenge } = approval;
    const [basicId = ''] = Buffer.from(authorization?.replace(/^Basic /u, '') ?? '', 'base64')
      .toString()
      .split(':');
    const authenticated =
      form.get('client_id') === clientId ? form.has('client_secret') : basicId === clientId;
    if (!authenticated) return 'the client does not authenticate as the one that asked';
    if (form.get('redirect_uri') !== redirectUri) return 'redirect_uri is not the one asked with';
    const verifier = createHash('sha256').update(form.get('code_verifier') ?? '');
    if (codeChallenge !== undefined && verifier.digest('base64url') !== codeChallenge) {
      return 'code_verifier does not match the code challenge';
    }
    return approval;
  };

  const answerToken = async (request: Request): Promise<Response> => {
    const form = new URLSearchParams(await request.text());
    const approval = redeem(form, request.headers.get('authorization'));
    if (typeof approval === 'string') {
      const refusal = { error: 'invalid_grant', error_description: approval };
      // GitHub tells of a refused code in an answer of status 200.
      return Response.json(refusal, { status: provider === 'github' ? 200 : 400 });
    }
    const { account, clientId, nonce } = approval;
    const accessToken = randomUUID();
    accounts.set(accessToken, account);
    const token = { access_token: accessToken, token_type: 'Bearer', expires_in: lifetimeSeconds };
    const claims = protocol.claimsOf?.(account);
    if (claims === undefined) return Response.json(token);
    const iat = Math.floor(Date.now() / 1000);
    const times = { iat, exp: iat + lifetimeSeconds };
    const idToken = signer.signedToken({ ...claims, aud: clientId, nonce, ...times });
    return Response.json({ ...token, id_token: idToken });
  };

  const answer = async (url: URL, request: Request): Promise<Response> => {
    const address = `${url.origin}${url.pathname}`;
    if (request.method === 'POST' && protocol.token.test(address)) return answerToken(request);
    if (protocol.keys?.test(address) === true) return Response.json(signer.publicKeys());
    if (url.hostname.startsWith('graph.')) return new Response(null, { status: 404 });
    if (url.hostname.startsWith('api.')) {
      const token = request.headers.get('authorization')?.replace(/^Bearer /u, '') ?? '';
      const account = accounts.get(token);
      if (account === undefined) return Response.json({ message: 'Bad token' }, { status: 401 });
      const found = protocol.accountAt?.(account, url.pathname);
      if (found !== undefined) return Response.json(found);
    }
    throw refuse(`it has no answer to ${request.method} ${address}`);
  };

  return {
    hosts: protocol.hosts,
    answer,
    /**
     * Has the person of `account` approve what the app sent their browser to `authorizationUrl`
     * for, and returns the request by which the browser then comes back to the app.
     */
    approve: (authorizationUrl: string | URL, account: ProviderAccount): Request => {
      const url = new URL(authorizationUrl);
      const asked = url.searchParams;
      if (!protocol.authorization.test(`${url.origin}${url.pathname}`)) {
        throw refuse(`${url.origin}${url.pathname} is not where it asks for approval`);
      }
      const clientId = asked.get('client_id');
      const redirectUri = asked.get('redirect_uri');
      if (asked.get('response_type') !== 'code' || clientId === null || redirectUri === null) {
        throw refuse('the app asks for no code, or without client_id or redirect_uri');
      }
      const code = randomUUID();
      approvals.set(code, {
        account,
        clientId,
        redirectUri,
        nonce: asked.get('nonce') ?? undefined,
        codeChallenge: asked.get('code_challenge') ?? undefined,
      });
      const back = new URL(redirectUri);
      back.searchParams.set('code', code);
      back.searchParams.set('state', asked.get('state') ?? '');
      return new Request(back.href);
    },
  };
}

/**
 * Answers every `fetch` of this process that goes to Google, GitHub or Microsoft in their place,
 * until `restore`: the code exchange, with its PKCE check, the signing keys and the account. It
 * answers before the safe fetch and the guard of `refusePublicCalls`, whichever came first.
 */
export function stubProviders() {
  const google = createProviderStub('google');
  const github = createProviderStub('github');
  const microsoft = createProviderStub('microsoft');
  const restore = addFetchLayer('answering', ({ url, toRequest }) =>
    [google, github, microsoft]
      .find(({ hosts }) => hosts.includes(url.hostname))
      ?.answer(url, toRequest()),
  );
  return {
    google: { approve: google.approve },
    github: { approve: github.approve },
    microsoft: { approve: microsoft.approve },
    restore,
  };
}
