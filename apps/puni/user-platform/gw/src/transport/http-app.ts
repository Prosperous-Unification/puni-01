import { Elysia } from 'elysia';
import {
  closeCodes,
  frameText,
  invalidFrameRefusalOf,
  type PuniNamedErrorBody,
  readClientFrame,
} from '@puni-monorepo/user-platform-contracts';
import {
  admitSocket,
  answerFrame,
  closeIfUnadmitted,
  openSocket,
  type PuniGateway,
  releaseSocket,
} from '@puni-monorepo/user-platform-realtime';
import { logFailure } from '../log-failure';

export const socketPath = '/socket';

function refusal(error: string, description: string): PuniNamedErrorBody {
  return { error, error_description: description };
}

/**
 * Before there is a socket, for every request that asks for one, whichever route the router would
 * give it: a socket opens only at exactly the socket's path, a token in the address would be
 * written to every log on the way, and a page of another origin must not open one.
 */
function upgradeRefusalOf(request: Request, feOrigin: string) {
  if (!request.headers.has('upgrade')) return undefined;
  const url = new URL(request.url);
  if (url.pathname !== socketPath) {
    const description = `a socket opens only at ${socketPath}`;
    return { status: 404, body: refusal('not-found', description) } as const;
  }
  if (url.search !== '') {
    const description =
      'the socket address takes no query: send the access token in the auth frame';
    return { status: 400, body: refusal('token-in-url', description) } as const;
  }
  if (request.headers.get('origin') !== feOrigin) {
    const description = `a socket opens only from ${feOrigin}`;
    return { status: 403, body: refusal('origin-refused', description) } as const;
  }
  return undefined;
}

export function createGatewayHttpApp({
  gateway,
  feOrigin,
  authDeadlineMilliseconds,
  isAuthAnswering,
}: {
  readonly gateway: PuniGateway;
  readonly feOrigin: string;
  readonly authDeadlineMilliseconds: number;
  /** Whether auth answers for its key set; rejects where it does not answer at all. */
  readonly isAuthAnswering: () => Promise<boolean>;
}) {
  const deadlines = new Map<string, ReturnType<typeof setTimeout>>();
  return (
    new Elysia()
      .onError(({ code, error, status }) => {
        if (code === 'NOT_FOUND') {
          return status(404, refusal('not-found', 'the gateway has no such route'));
        }
        logFailure('a request failed', error);
        return status(500, refusal('internal-error', 'the gateway could not answer this request'));
      })
      // Before routing, as a socket route's own hooks cannot answer an upgrade with a refusal, and
      // the router also gives the socket's route to other paths, such as one with a trailing slash.
      .onRequest(({ request }) => {
        const refused = upgradeRefusalOf(request, feOrigin);
        return refused && Response.json(refused.body, { status: refused.status });
      })
      .get('/health', () => ({ status: 'ok' }))
      .get('/ready', async ({ status }) => {
        const notReady = refusal('not-ready', "auth's key set does not answer");
        try {
          return (await isAuthAnswering()) ? { status: 'ready' } : status(503, notReady);
        } catch (cause) {
          logFailure('not ready', cause);
          return status(503, notReady);
        }
      })
      .ws(socketPath, {
        open(ws) {
          const connection = ws.id;
          openSocket(gateway, {
            connection,
            send: (frame) => ws.send(frameText(frame)),
            close: (name, reason) => {
              ws.close(closeCodes[name], reason);
            },
          });
          const deadline = setTimeout(() => {
            deadlines.delete(connection);
            void closeIfUnadmitted(gateway, connection);
          }, authDeadlineMilliseconds);
          deadlines.set(connection, deadline);
        },
        message(ws, message) {
          // Elysia hands over a frame it could read as JSON already parsed.
          const text = typeof message === 'string' ? message : JSON.stringify(message);
          const { value: frame, problem } = readClientFrame(text);
          if (frame === undefined) {
            ws.send(frameText(invalidFrameRefusalOf(problem)));
            return;
          }
          void (frame.type === 'auth'
            ? admitSocket(gateway, ws.id, frame)
            : answerFrame(gateway, ws.id, frame));
        },
        close(ws) {
          clearTimeout(deadlines.get(ws.id));
          deadlines.delete(ws.id);
          releaseSocket(gateway, ws.id);
        },
      })
  );
}
