import { type AnyElysia, Elysia } from 'elysia';
import type { PuniNamedErrorBody } from '@puni-monorepo/user-platform-contracts';
import { logFailure } from '../log-failure';

/** A refusal in the shape of every other; what went wrong inside goes to the log, not the caller. */
function refusal(error: string, description: string): PuniNamedErrorBody {
  return { error, error_description: description };
}

export function createHttpApp({
  authPath,
  answerAuthRequest,
  readStore,
  ownRoutes,
}: {
  readonly authPath: string;
  readonly answerAuthRequest: (request: Request) => Promise<Response>;
  /** Any read of the store, which rejects where the store or its tables are missing. */
  readonly readStore: () => Promise<unknown>;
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
    .all(`${authPath}/*`, ({ request }) => answerAuthRequest(request), { parse: 'none' })
    .use(ownRoutes);
}
