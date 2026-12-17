import { BlockList, isIP } from 'node:net';
import { errnoOf } from '@puni-monorepo/shared-failures';
import type { PuniDnsResolver, PuniOutboundFetch } from '@puni-monorepo/user-platform-ports';
import { PuniAnswerTooLong, PuniOutboundRefused, PuniTestHostsRefused } from './failures';
import { type PuniOutboundRequest, redirectTargetOf, redirectedRequest } from './redirects';

export interface PuniSafeFetchOptions {
  readonly dnsResolver: PuniDnsResolver;
  /**
   * The address of each host of the reserved domain `.test` a test program serves itself, such as a
   * Keycloak on loopback. Only code gives it, and any other program is refused.
   */
  readonly testHosts?: ReadonlyMap<string, string>;
  /** Sends a request whose URL names the checked address; Bun's own fetch where absent. */
  readonly transport?: (url: URL, init: BunFetchRequestInit) => Promise<Response>;
}

type PuniFetchInput = Parameters<typeof fetch>[0];

function blockListOf(subnets: readonly string[]): BlockList {
  const list = new BlockList();
  for (const subnet of subnets) {
    const [network = '', length] = subnet.split('/');
    list.addSubnet(network, Number(length), isIP(network) === 6 ? 'ipv6' : 'ipv4');
  }
  return list;
}

/** What IANA's special-purpose registries keep off the public internet. */
const specialPurpose = blockListOf([
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/3',
  '2001::/23',
  '2001:db8::/32',
  '2002::/16',
  '3fff::/20',
]);
/** All of IPv6 that is public; what maps or translates an IPv4 address lies outside it. */
const globalUnicast = blockListOf(['2000::/3']);

function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !specialPurpose.check(address, 'ipv4');
  return (
    family === 6 && globalUnicast.check(address, 'ipv6') && !specialPurpose.check(address, 'ipv6')
  );
}

function hostOf(url: URL): string {
  return url.hostname.replace(/^\[|\]$/gu, '');
}

function refuse(url: URL, reason: string, cause?: unknown): never {
  throw new PuniOutboundRefused({ details: { host: hostOf(url), reason }, cause });
}

async function lookUpAddresses(url: URL, resolver: PuniDnsResolver): Promise<readonly string[]> {
  try {
    const answer = await resolver.resolve(hostOf(url));
    return answer.outcome === 'found' ? answer.records : [];
  } catch (cause) {
    return refuse(url, 'the lookup of its address failed', cause);
  }
}

/** The addresses `url` may be reached at, looked up once, so what is checked is what is connected to. */
async function findCheckedAddresses(
  url: URL,
  { dnsResolver, testHosts }: PuniSafeFetchOptions,
): Promise<readonly string[]> {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return refuse(url, `${url.protocol} is neither http: nor https:`);
  }
  const host = hostOf(url);
  const testAddress = testHosts?.get(host);
  if (testAddress !== undefined) return [testAddress];
  const addresses = isIP(host) === 0 ? await lookUpAddresses(url, dnsResolver) : [host];
  if (addresses.length === 0) return refuse(url, 'it has no address');
  if (!addresses.every(isPublicAddress)) {
    return refuse(url, 'it is at an address that is not public');
  }
  return addresses;
}

async function untilAborted<Value>(work: Promise<Value>, signal: AbortSignal): Promise<Value> {
  const aborted = Promise.withResolvers<never>();
  const abort = () => {
    aborted.reject(signal.reason);
  };
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) abort();
  try {
    return await Promise.race([work, aborted.promise]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

/** The failures of a connection that never opened, after which another address may be tried. */
const unopenedCodes = ['ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH'];

type PuniSend = NonNullable<PuniSafeFetchOptions['transport']>;

/** Sends `request`, as one to its own host, to the first of `addresses` that takes the connection. */
async function sendTo(
  addresses: readonly string[],
  { url, method, headers, body }: PuniOutboundRequest,
  { send, init }: { readonly send: PuniSend; readonly init: BunFetchRequestInit },
): Promise<Response> {
  headers.set('host', url.host);
  const pinned: BunFetchRequestInit = {
    ...init,
    method,
    headers,
    body: body ?? null,
    redirect: 'manual',
    // Bun keeps a connection by its address, so another host there would share it.
    keepalive: false,
    // Else a proxy the environment names is connected to instead.
    proxy: false,
    tls: isIP(hostOf(url)) === 0 ? { ...init.tls, serverName: url.hostname } : { ...init.tls },
  };
  const unopened: unknown[] = [];
  for (const address of addresses) {
    const target = new URL(url);
    target.hostname = isIP(address) === 6 ? `[${address}]` : address;
    try {
      return await send(target, pinned);
    } catch (cause) {
      if (!unopenedCodes.includes(errnoOf(cause) ?? '')) throw cause;
      unopened.push(cause);
    }
  }
  throw unopened[0];
}

const answerLimitBytes = 1024 * 1024;

/**
 * `response` with its whole body read, so that no caller can be made to hold a longer one. Bun
 * unpacks a body as it is read, so one packed small is cut off too, and a cancelled body closes the
 * connection.
 */
async function readWithinLimit(url: URL, response: Response): Promise<Response> {
  if (response.body === null) return response;
  const body: AsyncIterable<Uint8Array> = response.body;
  const chunks: Uint8Array[] = [];
  let length = 0;
  // Leaving the loop early cancels the body.
  for await (const chunk of body) {
    length += chunk.byteLength;
    if (length > answerLimitBytes) {
      const details = { host: hostOf(url), limitBytes: answerLimitBytes };
      throw new PuniAnswerTooLong({ details });
    }
    chunks.push(chunk);
  }
  const { status, statusText, headers } = response;
  return new Response(Buffer.concat(chunks), { status, statusText, headers });
}

const redirectLimit = 20;

async function fetchSafely(
  options: PuniSafeFetchOptions,
  input: PuniFetchInput,
  init: BunFetchRequestInit = {},
): Promise<Response> {
  const { transport: send = Bun.fetch } = options;
  const given =
    input instanceof Request ? new Request(input, init) : new Request(String(input), init);
  const { signal, redirect } = given;
  const asked = new URL(given.url);
  if (init.unix !== undefined || init.session !== undefined || Boolean(init.proxy)) {
    return refuse(asked, 'a socket, session or proxy of its own would pass by the checked address');
  }
  let request: PuniOutboundRequest = {
    url: asked,
    method: given.method,
    headers: new Headers(given.headers),
    body: given.body === null ? undefined : await given.arrayBuffer(),
  };
  for (let redirects = 0; redirects <= redirectLimit; redirects += 1) {
    const { url } = request;
    const addresses = await untilAborted(findCheckedAddresses(url, options), signal);
    const response = await sendTo(addresses, request, { send, init: { ...init, signal } });
    const target = redirect === 'manual' ? undefined : redirectTargetOf(url, response);
    if (target === undefined) {
      // Else the caller reads the address it was pinned to.
      return Object.defineProperties(await readWithinLimit(url, response), {
        url: { value: url.href },
        redirected: { value: redirects > 0 },
      });
    }
    await response.body?.cancel();
    if (redirect === 'error') return refuse(url, 'it redirects, which the request does not allow');
    request = redirectedRequest(request, { status: response.status, url: target });
  }
  return refuse(request.url, `more than ${String(redirectLimit)} redirects lead to it`);
}

/** The program itself says it is a test: a setting such as NODE_ENV could say so in production. */
function isTestProgram(): boolean {
  return /\.test(?:-host)?\.ts$/u.test(Bun.main);
}

function refuseUnsafeTestHosts(testHosts: ReadonlyMap<string, string>): void {
  if (!isTestProgram()) {
    const reason = 'this program is neither a .test.ts nor a .test-host.ts file';
    throw new PuniTestHostsRefused({ details: { reason } });
  }
  for (const host of testHosts.keys()) {
    if (/^[a-z\d.-]+\.test$/u.test(host)) continue;
    const reason = `${host} is not a lower-case name under .test, which no public name is`;
    throw new PuniTestHostsRefused({ details: { reason } });
  }
}

/**
 * A copy of `options` with a checked copy of its test hosts, so that no later change of the caller's
 * object or map reaches the fetch.
 */
function checkedOptionsOf({
  dnsResolver,
  testHosts,
  transport,
}: PuniSafeFetchOptions): PuniSafeFetchOptions {
  const copied = { dnsResolver, ...(transport !== undefined && { transport }) };
  if (testHosts === undefined) return copied;
  const checkedHosts = new Map(testHosts);
  refuseUnsafeTestHosts(checkedHosts);
  return { ...copied, testHosts: checkedHosts };
}

export function createSafeFetch(options: PuniSafeFetchOptions): PuniOutboundFetch {
  const checked = checkedOptionsOf(options);
  return { fetch: (url, init) => fetchSafely(checked, url, init) };
}

/**
 * Makes every `fetch` of this process safe against server-side request forgery, for the libraries
 * that take no fetch of their own, and returns what puts the earlier one back. Each request and each
 * redirect connects to the address checked for it, and rejects where the lookup fails, any address
 * of the host is not public or the answer is longer than 1 MiB.
 */
export function installSafeFetch(options: PuniSafeFetchOptions): () => void {
  const checked = checkedOptionsOf(options);
  const replaced = globalThis.fetch;
  globalThis.fetch = Object.assign(
    (input: PuniFetchInput, init?: BunFetchRequestInit) => fetchSafely(checked, input, init),
    {
      preconnect: () => {
        // A hint only, and one that would connect to an address nothing checked.
      },
    },
  );
  return () => {
    globalThis.fetch = replaced;
  };
}
