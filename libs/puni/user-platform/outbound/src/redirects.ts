import { PuniOutboundRefused } from './failures';

export interface PuniOutboundRequest {
  readonly url: URL;
  readonly method: string;
  readonly headers: Headers;
  readonly body: ArrayBuffer | undefined;
}

const redirectStatuses = [301, 302, 303, 307, 308];
const credentialHeaders = ['authorization', 'cookie', 'proxy-authorization'];
const bodyHeaders = [
  'content-encoding',
  'content-language',
  'content-length',
  'content-location',
  'content-type',
];

function becomesGet(status: number, method: string): boolean {
  if (status === 303) return method !== 'GET' && method !== 'HEAD';
  return (status === 301 || status === 302) && method === 'POST';
}

export function redirectTargetOf(url: URL, response: Response): URL | undefined {
  const location = response.headers.get('location');
  if (location === null || !redirectStatuses.includes(response.status)) return undefined;
  const target = URL.parse(location, url.href);
  if (target !== null) return target;
  throw new PuniOutboundRefused({
    details: { host: url.hostname, reason: 'it redirects to what is not a URL' },
  });
}

/**
 * The request that follows a redirect of `status` to `url`, as the fetch standard builds it, save
 * that a redirect from https to http is refused.
 */
export function redirectedRequest(
  request: PuniOutboundRequest,
  { status, url }: { readonly status: number; readonly url: URL },
): PuniOutboundRequest {
  if (request.url.protocol === 'https:' && url.protocol === 'http:') {
    const reason = 'a redirect leads to it from https to http';
    throw new PuniOutboundRefused({ details: { host: url.hostname, reason } });
  }
  const headers = new Headers(request.headers);
  if (url.origin !== request.url.origin) {
    for (const name of credentialHeaders) headers.delete(name);
  }
  if (!becomesGet(status, request.method)) return { ...request, url, headers };
  for (const name of bodyHeaders) headers.delete(name);
  return { url, method: 'GET', headers, body: undefined };
}
