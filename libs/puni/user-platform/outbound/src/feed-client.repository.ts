import { isSyntaxError } from '@puni-monorepo/shared-failures';
import {
  feedAfterHeader,
  feedPaths,
  gatewayCommandPath,
  type PuniFeedRecord,
  type PuniGatewayCommandRequest,
  type PuniNamedErrorBody,
  type PuniTopic,
  readFeedRecord,
  readNamedErrorBody,
} from '@puni-monorepo/user-platform-contracts';
import type { PuniKeyHandle } from '@puni-monorepo/user-platform-ports';
import { PuniAuthAnswerUnusable } from './failures';
import type { PuniAuthServer } from './introspection-client.repository';

type PuniTransport = (url: URL, init: RequestInit) => Promise<Response>;

export interface PuniFeedClientOptions {
  /** PUNI_AUTH_URL, auth's issuer. */
  readonly issuer: string;
  /** Sends a topic's read, which ends by its timeout. */
  readonly authServer: PuniAuthServer;
  /** The gateway's client, the one auth serves its feed to, and the key it proves itself by. */
  readonly clientId: string;
  readonly clientKey: PuniKeyHandle;
  /** Sends the stream, which no timeout may end; Bun's own fetch where absent. */
  readonly transport?: PuniTransport;
  /** How long the stream may take to answer before it is given up. */
  readonly openMilliseconds?: number;
}

export type PuniFeedStream =
  | {
      readonly outcome: 'records';
      /** The cursor the records come after: the one asked, or auth's last for `head`. */
      readonly after: number;
      readonly records: AsyncIterable<PuniFeedRecord>;
      stop(): void;
    }
  | { readonly outcome: 'resume-too-old' };

export type PuniCommandAnswer =
  | { readonly outcome: 'done' }
  | { readonly outcome: 'refused'; readonly refusal: PuniNamedErrorBody };

export type PuniTopicRead =
  | { readonly outcome: 'events'; readonly events: readonly PuniFeedRecord[] }
  | { readonly outcome: 'resume-too-old' };

/** better-auth's default base path, under which auth serves its plugins' routes, the feed's too. */
const authBasePath = '/api/auth';
const assertionType = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';
const resumeTooOldStatus = 410;

const base64url = (bytes: Uint8Array | string) => Buffer.from(bytes).toString('base64url');

/** RFC 7523's client assertion for `audience`, as the introspection client signs one. */
async function signClientAssertion(
  { clientId, clientKey }: PuniFeedClientOptions,
  audience: string,
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const header = base64url(JSON.stringify({ alg: clientKey.alg, typ: 'JWT' }));
  const claims = { iss: clientId, sub: clientId, aud: audience, jti: crypto.randomUUID() };
  const payload = base64url(JSON.stringify({ ...claims, iat: now, exp: now + 60 }));
  const signature = await clientKey.sign(new TextEncoder().encode(`${header}.${payload}`));
  return `${header}.${payload}.${base64url(signature)}`;
}

const unusable = (endpoint: string, reason: string, cause?: unknown) =>
  new PuniAuthAnswerUnusable({ details: { endpoint, reason }, cause });

/** Auth's named refusal in `answer`'s body; nothing where the body is none. */
async function namedErrorOf(answer: Response): Promise<PuniNamedErrorBody | undefined> {
  let received: unknown;
  try {
    received = JSON.parse(await answer.text());
  } catch (cause) {
    if (!isSyntaxError(cause)) throw cause;
    return undefined;
  }
  return readNamedErrorBody(received).value;
}

async function refusalOf(endpoint: string, answer: Response): Promise<Error> {
  const status = `it has the status ${String(answer.status)}`;
  const body = await namedErrorOf(answer);
  if (body === undefined) return unusable(endpoint, status);
  return unusable(endpoint, `${status}, ${body.error}: ${body.error_description}`);
}

function recordOf(endpoint: string, received: unknown): PuniFeedRecord {
  const { value, problem } = readFeedRecord(received);
  if (value === undefined) throw unusable(endpoint, `a record is unreadable: ${problem}`);
  return value;
}

/** Each line of the stream as a record, as the lines come. */
async function* recordsOf(endpoint: string, body: ReadableStream<Uint8Array>) {
  const decoder = new TextDecoder();
  let rest = '';
  for await (const chunk of body) {
    const lines = (rest + decoder.decode(chunk, { stream: true })).split('\n');
    rest = lines.pop() ?? '';
    for (const line of lines) {
      if (line === '') continue;
      let received: unknown;
      try {
        received = JSON.parse(line);
      } catch (cause) {
        throw unusable(endpoint, 'a line of the stream is no JSON', cause);
      }
      yield recordOf(endpoint, received);
    }
  }
  if (rest !== '') throw unusable(endpoint, 'the stream ended inside a record');
}

/** The cursor auth names in the stream's header. */
function afterOf(endpoint: string, answer: Response): number {
  const named = answer.headers.get(feedAfterHeader) ?? '';
  const after = /^\d+$/u.test(named) ? Number(named) : Number.NaN;
  if (!Number.isSafeInteger(after)) {
    throw unusable(
      endpoint,
      `its ${feedAfterHeader} header is no cursor: ${JSON.stringify(named)}`,
    );
  }
  return after;
}

/**
 * Auth's event feed, read as the gateway's client by private_key_jwt: `streamAfter` streams every
 * topic's records after a cursor, or after auth's last for `head`, until auth ends the stream or
 * `stop` is called, and `readTopic` reads one topic's records after a sequence, for a resume. A
 * point auth has pruned past is `resume-too-old`; any other refusal is thrown, naming auth's
 * answer. `sendCommand` forwards a client's command with the socket's token; auth's named refusal
 * of it is answered, not thrown.
 */
export function createFeedClient(options: PuniFeedClientOptions) {
  const { issuer, authServer, transport = Bun.fetch, openMilliseconds = 2000 } = options;
  const addressOf = (path: string) => new URL(`${authBasePath}${path}`, issuer);
  const formOf = async (address: URL, fields: Readonly<Record<string, string>>) =>
    new URLSearchParams({
      ...fields,
      client_assertion_type: assertionType,
      client_assertion: await signClientAssertion(options, address.href),
    });
  const formHeaders = { 'content-type': 'application/x-www-form-urlencoded' };

  return {
    async streamAfter(cursor: number | 'head'): Promise<PuniFeedStream> {
      const endpoint = 'event feed';
      const address = addressOf(feedPaths.events);
      const body = await formOf(address, { after: String(cursor) });
      const stopping = new AbortController();
      const late = setTimeout(() => {
        stopping.abort(unusable(endpoint, `it did not answer in ${String(openMilliseconds)} ms`));
      }, openMilliseconds);
      const answer = await transport(address, {
        method: 'POST',
        headers: { ...formHeaders, accept: 'application/x-ndjson' },
        body,
        signal: stopping.signal,
      }).finally(() => {
        clearTimeout(late);
      });
      if (answer.status === resumeTooOldStatus) return { outcome: 'resume-too-old' };
      if (!answer.ok || answer.body === null) throw await refusalOf(endpoint, answer);
      return {
        outcome: 'records',
        after: afterOf(endpoint, answer),
        records: recordsOf(endpoint, answer.body),
        stop: () => {
          stopping.abort();
        },
      };
    },
    async readTopic(topic: PuniTopic, after: number): Promise<PuniTopicRead> {
      const endpoint = "event feed's topic read";
      const address = addressOf(feedPaths.topicEvents);
      const body = await formOf(address, { topic, after: String(after) });
      const answer = await authServer.send(address, {
        method: 'POST',
        headers: { ...formHeaders, accept: 'application/json' },
        body,
      });
      if (answer.status === resumeTooOldStatus) return { outcome: 'resume-too-old' };
      if (!answer.ok) throw await refusalOf(endpoint, answer);
      const read: unknown = await answer.json();
      const events =
        typeof read === 'object' && read !== null && 'events' in read ? read.events : undefined;
      if (!Array.isArray(events)) throw unusable(endpoint, 'it names no events');
      return { outcome: 'events', events: events.map((event) => recordOf(endpoint, event)) };
    },
    async sendCommand(asked: PuniGatewayCommandRequest): Promise<PuniCommandAnswer> {
      const endpoint = 'gateway command';
      const address = addressOf(gatewayCommandPath);
      const body = await formOf(address, asked);
      const answer = await authServer.send(address, {
        method: 'POST',
        headers: { ...formHeaders, accept: 'application/json' },
        body,
      });
      if (answer.ok) return { outcome: 'done' };
      const refusal = await namedErrorOf(answer);
      if (refusal === undefined) {
        throw unusable(endpoint, `it has the status ${String(answer.status)}`);
      }
      return { outcome: 'refused', refusal };
    },
  };
}
