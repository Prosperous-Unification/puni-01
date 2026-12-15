import { randomBytes } from 'node:crypto';
import { onTestFinished } from 'bun:test';
import { rateLimited } from '@puni-monorepo/user-platform-contracts';
import { routeLimits } from '@puni-monorepo/user-platform-identity';
import { challengeTokenHeader } from './abuse-guards';
import { createTestStorePath, makeTestSettings, noOutbound, openTestAuth } from './auth.test-host';
import { composeAuth } from './composition';

const url = 'http://auth.example.test';

/** The address auth sees the test's connections come from: the fe's server, where it is trusted. */
const feServer = '127.0.0.1';

export { rateLimited, routeLimits };

interface PuniSent {
  readonly method?: string;
  readonly body?: Readonly<Record<string, unknown>>;
  /** What the request carries in X-Forwarded-For, if anything. */
  readonly forwardedFor?: string;
  readonly challenge?: string | undefined;
}

type PuniHttp = Awaited<ReturnType<typeof composeAuth>>['http'];

/** Serves `http` on a port of this machine until the running test ends, and sends to it from there. */
function serve(http: PuniHttp) {
  http.listen({ port: 0, hostname: feServer });
  onTestFinished(() => http.stop(true));
  const port = String(http.server?.port);
  return (path: string, { method = 'POST', body, forwardedFor, challenge }: PuniSent = {}) =>
    fetch(`http://${feServer}:${port}${path}`, {
      method,
      redirect: 'manual',
      headers: {
        origin: url,
        ...(body && { 'content-type': 'application/json' }),
        ...(forwardedFor !== undefined && { 'x-forwarded-for': forwardedFor }),
        ...(challenge !== undefined && { [challengeTokenHeader]: challenge }),
      },
      ...(body && { body: JSON.stringify(body) }),
    });
}

/**
 * Auth served on a port of this machine, trusting `trustedProxies`, which by default are the fe's
 * server, as which the test sends; `more` are further settings.
 */
export async function openAbuseFlow(
  dialect: 'sqlite' | 'postgres',
  {
    trustedProxies = feServer,
    more = {},
  }: { readonly trustedProxies?: string; readonly more?: Readonly<Record<string, string>> } = {},
) {
  const auth = await openTestAuth({
    dialect,
    more: { PUNI_AUTH_TRUSTED_PROXIES: trustedProxies, ...more },
  });
  const send = serve(auth.http);
  const challenge = auth.settings['PUNI_AUTH_CHALLENGE_TOKEN'];
  const password = randomBytes(16).toString('hex');
  /** As the fe's server sends a request of `client`, which wrote `forwardedFor` itself, if anything. */
  const sendFrom = (client: string, path: string, sent: PuniSent = {}) =>
    send(path, {
      ...sent,
      forwardedFor: sent.forwardedFor === undefined ? client : `${sent.forwardedFor}, ${client}`,
    });
  return {
    auth,
    send,
    sendFrom,
    challenge,
    /** An email sign-up of `email` by `client`, with a passed challenge. */
    signUpFrom: (client: string, email: string, sent: PuniSent = {}) =>
      sendFrom(client, '/api/auth/sign-up/email', {
        body: { name: 'Ada', email, password },
        challenge,
        ...sent,
      }),
    resetFrom: (client: string, email: string) =>
      sendFrom(client, '/api/auth/request-password-reset', {
        body: { email, redirectTo: '/reset' },
      }),
    /** A second auth over the same store with the same settings, served from now on. */
    openSecondInstance: async () => {
      const second = await composeAuth(auth.settings, noOutbound);
      onTestFinished(() => second.close());
      const sendToSecond = serve(second.http);
      return (client: string, path: string, sent: PuniSent = {}) =>
        sendToSecond(path, { ...sent, forwardedFor: client });
    },
  };
}

/** Auth composed with every setting a test gives it but the challenge's token. */
export function composeWithoutChallenge() {
  const settings = makeTestSettings(createTestStorePath());
  return composeAuth(
    Object.fromEntries(
      Object.entries(settings).filter(([name]) => name !== 'PUNI_AUTH_CHALLENGE_TOKEN'),
    ),
    noOutbound,
  );
}

/** What a client reads of an answer: its status, its body and when it may come again. */
export async function readAnswer(answer: Response) {
  const text = await answer.text();
  return {
    status: answer.status,
    retryAfter: answer.headers.get('x-retry-after'),
    body: text === '' ? undefined : (JSON.parse(text) as unknown),
  };
}
