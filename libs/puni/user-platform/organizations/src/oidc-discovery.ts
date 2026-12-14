import { type } from 'arktype';
import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';
import type { PuniOidcConnection, PuniOutboundFetch } from '@puni-monorepo/user-platform-ports';

export type PuniDiscoveredProvider = Pick<
  PuniOidcConnection,
  | 'issuer'
  | 'authorizationEndpoint'
  | 'tokenEndpoint'
  | 'jwksEndpoint'
  | 'userInfoEndpoint'
  | 'tokenEndpointAuthentication'
>;

export interface PuniDiscoveryPorts {
  readonly outboundFetch: PuniOutboundFetch;
  /** Hosts that may be reached by plain http; the safe fetch takes them from a test program only. */
  readonly testHosts?: ReadonlyMap<string, string> | undefined;
  /**
   * Takes why a request failed. The person who registers is told only that it did, since the reason
   * may name an address that was looked up, and so map a network they cannot see.
   */
  readonly logFailure: (what: string, cause: unknown) => void;
}

const discoveryPath = '/.well-known/openid-configuration';

const discoveryDocument = type({
  issuer: 'string.url',
  authorization_endpoint: 'string.url',
  token_endpoint: 'string.url',
  jwks_uri: 'string.url',
  'userinfo_endpoint?': 'string.url',
  'token_endpoint_auth_methods_supported?': 'string[]',
});

function insecureProblemOf(name: string, url: URL, { testHosts }: PuniDiscoveryPorts) {
  if (url.protocol === 'https:' || testHosts?.has(url.hostname) === true) return undefined;
  return `the ${name} must be an https URL`;
}

/** The document's own default, and the order of preference, is `client_secret_basic`. */
function authenticationOf(supported: readonly string[] = ['client_secret_basic']) {
  return (['client_secret_basic', 'client_secret_post'] as const).find((method) =>
    supported.includes(method),
  );
}

async function readDocument(
  url: URL,
  { outboundFetch, logFailure }: PuniDiscoveryPorts,
  signal: AbortSignal,
): Promise<PuniValueOrProblem<typeof discoveryDocument.infer>> {
  let received: unknown;
  try {
    const response = await outboundFetch.fetch(url, { redirect: 'error', signal });
    if (!response.ok) {
      await response.body?.cancel();
      return { problem: `the discovery URL answered ${String(response.status)}` };
    }
    received = await response.json();
  } catch (cause) {
    logFailure(`the discovery document at ${url.host} cannot be read`, cause);
    return { problem: 'the discovery document cannot be read' };
  }
  const document = discoveryDocument(received);
  if (!(document instanceof type.errors)) return { value: document };
  const problems = [...document].map(
    ({ path, expected }) => `${path.join('.')} must be ${expected}`,
  );
  return { problem: `the discovery document is refused: ${problems.join('; ')}` };
}

/** Says why no request may be sent to `url`, by sending one: only the fetch knows its address. */
async function probe(
  name: string,
  url: URL,
  ports: PuniDiscoveryPorts,
  signal: AbortSignal,
): Promise<string | undefined> {
  const insecure = insecureProblemOf(name, url, ports);
  if (insecure !== undefined) return insecure;
  try {
    const init = { method: 'HEAD', redirect: 'manual', signal } as const;
    const response = await ports.outboundFetch.fetch(url, init);
    await response.body?.cancel();
    return undefined;
  } catch (cause) {
    ports.logFailure(`the ${name} at ${url.host} cannot be used`, cause);
    return `the ${name} cannot be used`;
  }
}

/** The provider that `discoveryUrl` describes, if it speaks for its issuer and every endpoint can be used. */
export async function discoverOidcProvider(
  ports: PuniDiscoveryPorts,
  { discoveryUrl, signal }: { readonly discoveryUrl: string; readonly signal: AbortSignal },
): Promise<PuniValueOrProblem<PuniDiscoveredProvider>> {
  const url = new URL(discoveryUrl);
  const insecure = insecureProblemOf('discovery URL', url, ports);
  if (insecure !== undefined) return { problem: insecure };
  const { value: document, problem } = await readDocument(url, ports, signal);
  if (document === undefined) return { problem };
  if (`${document.issuer.replace(/\/$/u, '')}${discoveryPath}` !== url.href) {
    return { problem: `the discovery URL is not the issuer followed by ${discoveryPath}` };
  }
  const endpoints = {
    authorization_endpoint: document.authorization_endpoint,
    token_endpoint: document.token_endpoint,
    jwks_uri: document.jwks_uri,
    ...(document.userinfo_endpoint !== undefined && {
      userinfo_endpoint: document.userinfo_endpoint,
    }),
  };
  const problems = await Promise.all(
    Object.entries(endpoints).map(([name, endpoint]) =>
      probe(name, new URL(endpoint), ports, signal),
    ),
  );
  const unusable = problems.filter((each) => each !== undefined);
  if (unusable.length > 0) return { problem: unusable.join('; ') };
  const tokenEndpointAuthentication = authenticationOf(
    document.token_endpoint_auth_methods_supported,
  );
  if (tokenEndpointAuthentication === undefined) {
    return {
      problem: 'the token_endpoint takes neither client_secret_basic nor client_secret_post',
    };
  }
  return {
    value: {
      issuer: document.issuer,
      authorizationEndpoint: document.authorization_endpoint,
      tokenEndpoint: document.token_endpoint,
      jwksEndpoint: document.jwks_uri,
      userInfoEndpoint: document.userinfo_endpoint,
      tokenEndpointAuthentication,
    },
  };
}
