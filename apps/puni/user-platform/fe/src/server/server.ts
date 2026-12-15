import { describeCause } from '@puni-monorepo/shared-failures';
import { assetPrefix, type PuniFeBundle } from '../build/bundle';
import { PuniCallerAddressUnknown } from '../failures';
import { findPage } from '../router';
import { forwardToAuth } from './forward';

const reloadPath = `${assetPrefix}reload`;
const reloadScript = `<script type="module">new EventSource('${reloadPath}').addEventListener('message', () => location.reload());</script>`;

export interface PuniFePages {
  readonly current: () => PuniFeBundle;
  /** Given in development alone: each page reloads when it calls `listener`. */
  readonly watch?: (listener: () => void) => () => void;
}

function refusal(status: number, error: string, description: string): Response {
  return Response.json({ error, error_description: description }, { status });
}

function answerReloads(request: Request, watch: NonNullable<PuniFePages['watch']>): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      // A comment, so that the browser has the answer's headers before the first change.
      controller.enqueue(encoder.encode(': watching\n\n'));
      const stop = watch(() => {
        controller.enqueue(encoder.encode('data: reload\n\n'));
      });
      request.signal.addEventListener('abort', stop);
    },
  });
  return new Response(stream, {
    headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store' },
  });
}

function answerOwn(request: Request, pathname: string, pages: PuniFePages): Response | undefined {
  const { page, assets } = pages.current();
  if (findPage(pathname) !== undefined) {
    const html =
      pages.watch === undefined ? page : page.replace('</head>', `${reloadScript}</head>`);
    return new Response(html, {
      headers: { 'content-type': 'text/html;charset=utf-8', 'cache-control': 'no-store' },
    });
  }
  if (pathname === reloadPath && pages.watch !== undefined) {
    return answerReloads(request, pages.watch);
  }
  const asset = assets.get(pathname);
  if (asset === undefined) return undefined;
  const caching = pages.watch === undefined ? 'public, max-age=31536000, immutable' : 'no-store';
  return new Response(asset, { headers: { 'content-type': asset.type, 'cache-control': caching } });
}

export function serveFe({
  port,
  authOrigin,
  pages,
}: {
  readonly port: number;
  readonly authOrigin: string;
  readonly pages: PuniFePages;
}) {
  return Bun.serve({
    port,
    async fetch(request, server) {
      const { pathname } = new URL(request.url);
      if (request.method === 'GET' || request.method === 'HEAD') {
        const own = answerOwn(request, pathname, pages);
        if (own !== undefined) {
          if (pathname === reloadPath) server.timeout(request, 0);
          return own;
        }
      }
      const callerAddress = server.requestIP(request)?.address;
      if (callerAddress === undefined) throw new PuniCallerAddressUnknown({ details: {} });
      try {
        return await forwardToAuth(request, { authOrigin, callerAddress });
      } catch (cause) {
        console.error(`fe: auth at ${authOrigin} did not answer: ${describeCause(cause)}`);
        return refusal(502, 'auth-unreachable', "the fe's server could not reach auth");
      }
    },
    error(cause) {
      console.error(`fe: a request failed: ${describeCause(cause)}`);
      return refusal(500, 'internal-error', "the fe's server could not answer this request");
    },
  });
}
