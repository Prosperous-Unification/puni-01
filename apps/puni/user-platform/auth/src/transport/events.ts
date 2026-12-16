import { getOAuthProviderApi, type OAuthOptions, type Scope } from '@better-auth/oauth-provider';
import { APIError, type BetterAuthPlugin } from 'better-auth';
import { createAuthEndpoint } from 'better-auth/api';
import {
  feedAfterHeader,
  feedPaths,
  feedStreamType,
  gatewayCommandPath,
  type PuniDelegationRevokedBody,
  type PuniFeedRecord,
  type PuniGatewayCommandRequest,
  type PuniTopic,
  readFeedStreamRequest,
  readGatewayCommandRequest,
  readTopicEventsRequest,
  resumeTooOld,
} from '@puni-monorepo/user-platform-contracts';
import { logFailure } from '../log-failure';
import { type PuniOrRefusal, refuse } from './signed-in';

type PuniFeedRecords =
  { readonly records: readonly PuniFeedRecord[] } | { readonly outcome: 'resume-too-old' };

export interface PuniFeedRequests {
  /** The one client the feed is served to, the gateway's; none where auth names no gateway. */
  readonly readerClient: string | undefined;
  readonly recordsAfter: (cursor: number) => Promise<PuniFeedRecords>;
  readonly topicRecordsAfter: (topic: PuniTopic, sequence: number) => Promise<PuniFeedRecords>;
  readonly headCursor: () => Promise<number>;
  /** Decides a command as the route for it decides one, by the person the token names. */
  readonly answerCommand: (
    asked: PuniGatewayCommandRequest & { readonly client: string },
  ) => Promise<PuniOrRefusal<{ readonly answer: PuniDelegationRevokedBody }>>;
}

/** How long the stream waits before it reads the feed again where it found nothing new. */
const pollMs = 200;
/** How many reads a stream makes before it ends, about five minutes. */
const streamReads = 1500;

const form = { allowedMediaTypes: ['application/x-www-form-urlencoded'] };

function refuseRequest(problem: string): never {
  throw new APIError('BAD_REQUEST', { error: 'invalid_request', error_description: problem });
}

/** oauth-provider's client check; only the gateway's client, by private_key_jwt, is admitted. */
async function admitReader(
  context: Parameters<typeof getOAuthProviderApi>[0],
  oauthOptions: OAuthOptions<Scope[]>,
  readerClient: string | undefined,
): Promise<string> {
  const { clientId, method } = await getOAuthProviderApi(
    context,
    oauthOptions,
  ).authenticateClient();
  if (method !== 'private_key_jwt') {
    throw new APIError('UNAUTHORIZED', {
      error: 'invalid_client',
      error_description: `the event feed takes private_key_jwt, not ${method ?? 'no'} client authentication`,
    });
  }
  if (readerClient === undefined || clientId !== readerClient) {
    throw new APIError('FORBIDDEN', {
      error: 'access_denied',
      error_description: `only the gateway's client is served here, not ${clientId}`,
    });
  }
  return clientId;
}

const lines = (records: readonly PuniFeedRecord[]) =>
  new TextEncoder().encode(records.map((record) => `${JSON.stringify(record)}\n`).join(''));

const wait = () => new Promise((resolve) => setTimeout(resolve, pollMs));

/** Bun sends a streamed answer's headers only with its first bytes, so a stream with no record yet opens with this. */
const emptyLine = new TextEncoder().encode('\n');

/**
 * The records `first` and then each committed after them, as they come, for `streamReads` reads;
 * it ends early where the reader stops or the feed is pruned past it, which a new stream then says.
 */
function streamOf(
  first: readonly PuniFeedRecord[],
  after: number,
  recordsAfter: PuniFeedRequests['recordsAfter'],
): ReadableStream<Uint8Array> {
  let cursor = first.at(-1)?.cursor ?? after;
  let reads = 0;
  let isCancelled = false;
  return new ReadableStream({
    start(controller) {
      controller.enqueue(first.length > 0 ? lines(first) : emptyLine);
    },
    async pull(controller) {
      try {
        while (!isCancelled && reads < streamReads) {
          reads += 1;
          const read = await recordsAfter(cursor);
          if ('outcome' in read) break;
          const last = read.records.at(-1);
          if (last !== undefined) {
            cursor = last.cursor;
            controller.enqueue(lines(read.records));
            return;
          }
          await wait();
        }
        if (!isCancelled) controller.close();
      } catch (cause) {
        // A read the reader stopped waiting for is nobody's failure: auth may be closing under it.
        if (isCancelled) return;
        logFailure("the event feed's stream failed", cause);
        controller.error(cause);
      }
    },
    cancel() {
      isCancelled = true;
    },
  });
}

const noStore = { 'cache-control': 'no-store' };
const gone = () => Response.json(resumeTooOld, { status: 410, headers: noStore });

/**
 * Auth's event feed, to the gateway's client proven by private_key_jwt. `feedPaths.events` streams
 * every topic's records after the form's `after` cursor, or after the last one for `head`, one JSON
 * record per line, in the order their transactions committed, until the client stops or about five
 * minutes pass, after which it asks again from its last cursor; `feedAfterHeader` names the cursor
 * it streams after. `feedPaths.topicEvents` answers one topic's records after the form's `after`
 * sequence as `{ events }`, for a resume. A point the daily job has pruned past is answered 410 with
 * `resume-too-old`. `gatewayCommandPath` decides a client's command the gateway forwards with the
 * socket's token, answering as the route for it does.
 */
export function eventFeedPluginOf(
  requests: PuniFeedRequests,
  { oauthOptions }: { readonly oauthOptions: OAuthOptions<Scope[]> },
) {
  const { readerClient } = requests;
  return {
    id: 'puni-event-feed',
    endpoints: {
      puniFeedEvents: createAuthEndpoint(
        feedPaths.events,
        // oauth-provider's client check reads the form again from the request.
        { method: 'POST', cloneRequest: true, metadata: form },
        async (context) => {
          const { value: asked, problem } = readFeedStreamRequest(context.body);
          if (asked === undefined) refuseRequest(problem);
          await admitReader(context, oauthOptions, readerClient);
          const after = asked.after === 'head' ? await requests.headCursor() : asked.after;
          const read = await requests.recordsAfter(after);
          if ('outcome' in read) return gone();
          const body = streamOf(read.records, after, requests.recordsAfter);
          const headers = {
            ...noStore,
            'content-type': feedStreamType,
            [feedAfterHeader]: String(after),
          };
          return new Response(body, { headers });
        },
      ),
      puniTopicEvents: createAuthEndpoint(
        feedPaths.topicEvents,
        { method: 'POST', cloneRequest: true, metadata: form },
        async (context) => {
          const { value: asked, problem } = readTopicEventsRequest(context.body);
          if (asked === undefined) refuseRequest(problem);
          await admitReader(context, oauthOptions, readerClient);
          const read = await requests.topicRecordsAfter(asked.topic, asked.after);
          if ('outcome' in read) return gone();
          return Response.json({ events: read.records }, { headers: noStore });
        },
      ),
      puniGatewayCommand: createAuthEndpoint(
        gatewayCommandPath,
        { method: 'POST', cloneRequest: true, metadata: form },
        async (context) => {
          const { value: asked, problem } = readGatewayCommandRequest(context.body);
          if (asked === undefined) refuseRequest(problem);
          const client = await admitReader(context, oauthOptions, readerClient);
          const answer = await requests.answerCommand({ ...asked, client });
          if ('refusal' in answer) return refuse(answer.refusal);
          return Response.json(answer.answer, { headers: noStore });
        },
      ),
    },
  } satisfies BetterAuthPlugin;
}
