import { type AnyElysia, Elysia } from 'elysia';
import {
  type PuniNamedErrorBody,
  rateLimited,
  retryAfterHeader,
} from '@puni-monorepo/user-platform-contracts';
import { logFailure } from '../log-failure';
import { refuse } from './signed-in';

/** What of Bun's server tells the address a request came from; null where it is not serving. */
type PuniConnections = { requestIP(request: Request): { readonly address: string } | null } | null;

/** None for a request answered in this process, or come by a local socket, which has no address. */
export function connectionOf(request: Request, server: PuniConnections): string | undefined {
  return server?.requestIP(request)?.address;
}

export const limitedResponseOf = (retryAfterSeconds: number | string) =>
  Response.json(rateLimited, {
    status: 429,
    headers: { [retryAfterHeader]: String(retryAfterSeconds) },
  });

/** better-auth's limiter answers in a shape of its own, which this replaces by auth's. */
function inLimitedShape(response: Response): Response {
  const retryAfter = response.headers.get(retryAfterHeader);
  return response.status === 429 && retryAfter !== null ? limitedResponseOf(retryAfter) : response;
}

/** A refusal in the shape of every other; what went wrong inside goes to the log, not the caller. */
function refusal(error: string, description: string): PuniNamedErrorBody {
  return { error, error_description: description };
}

export function createHttpApp({
  authPath,
  answerAuthRequest,
  judgeCaller,
  countOwnRequest,
  readStore,
  confineSession,
  ownRoutes,
}: {
  readonly authPath: string;
  readonly answerAuthRequest: (request: Request) => Promise<Response>;
  /** The headers with X-Forwarded-For as auth judges it, and the client's IP read from those. */
  readonly judgeCaller: (
    headers: Headers,
    connection: string | undefined,
  ) => { readonly headers: Headers; readonly ip: string };
  /** Counts a request of auth's own `route`; where it is beyond a limit, the seconds to wait. */
  readonly countOwnRequest: (route: string, ip: string) => Promise<number | undefined>;
  /** Any read of the store, which rejects where the store or its tables are missing. */
  readonly readStore: () => Promise<unknown>;
  /** Why the request's session may not ask `route`, auth's own or better-auth's, of `organization`. */
  readonly confineSession: (
    request: Request,
    asked: { readonly route: string; readonly organization: string | undefined },
  ) => Promise<PuniNamedErrorBody | undefined>;
  /** The routes auth answers itself, beside better-auth's. */
  readonly ownRoutes: AnyElysia;
}) {
  return new Elysia()
    .onError(({ code, error, status }) => {
      if (code === 'NOT_FOUND') return status(404, refusal('not-found', 'auth has no such route'));
      logFailure('a request failed', error);
      return status(500, refusal('internal-error', 'auth could not answer this request'));
    })
    .get('/health', () => ({ status: 'ok' }))
    .get('/ready', async ({ status }) => {
      try {
        await readStore();
        return { status: 'ready' };
      } catch (cause) {
        logFailure('not ready', cause);
        return status(503, refusal('not-ready', "auth's store does not answer"));
      }
    })
    .onBeforeHandle({ as: 'global' }, async ({ request, server, route, params }) => {
      if (route !== `${authPath}/*`) {
        // The headers alone, since a request made from this one would take its body.
        const { ip } = judgeCaller(request.headers, connectionOf(request, server));
        const retryAfter = await countOwnRequest(route, ip);
        if (retryAfter !== undefined) return limitedResponseOf(retryAfter);
      }
      // A route without parameters has none at all.
      const organization = (params as { readonly organization?: string } | undefined)?.organization;
      const confined = await confineSession(request, { route, organization });
      return confined === undefined ? undefined : refuse(confined);
    })
    .all(
      `${authPath}/*`,
      async ({ request, server }) => {
        const { headers } = judgeCaller(request.headers, connectionOf(request, server));
        return inLimitedShape(await answerAuthRequest(new Request(request, { headers })));
      },
      { parse: 'none' },
    )
    .use(ownRoutes);
}
