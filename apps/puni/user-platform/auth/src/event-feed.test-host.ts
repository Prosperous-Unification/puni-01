import { feedPaths, type PuniFeedRecord } from '@puni-monorepo/user-platform-contracts';
import { openIntrospectionFlow } from './introspection-flow.test-host';

const authUrl = 'http://auth.example.test';
const gatewayUrl = 'https://gateway.example.test';
const streamAddress = `${authUrl}/api/auth${feedPaths.events}`;
const topicAddress = `${authUrl}/api/auth${feedPaths.topicEvents}`;
const assertionType = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';
/** How long a read of the stream waits for the records it expects. */
const streamWaitMs = 5000;

type Fields = Readonly<Record<string, string>>;

/** Every whole line of `text` as a record, and what is left after the last line. */
function splitLines(text: string): { readonly records: PuniFeedRecord[]; readonly rest: string } {
  const parts = text.split('\n');
  const rest = parts.pop() ?? '';
  // An empty line carries no record: the stream opens with one where it has none yet.
  const lines = parts.filter((line) => line !== '');
  return { records: lines.map((line) => JSON.parse(line) as PuniFeedRecord), rest };
}

/**
 * The introspection flow with auth's gateway named, so its client reads the event feed, on a clock
 * the test may move ahead, for the daily job.
 */
export async function openEventFeedFlow(dialect: 'sqlite' | 'postgres') {
  let movedTo: Date | undefined;
  const clock = { now: () => movedTo ?? new Date() };
  const flow = await openIntrospectionFlow(dialect, { gatewayUrl, clock });

  /** The gateway's client's credentials for `address`, or `fields` in their place. */
  const credentialsOf = async (address: string, fields: Fields | undefined) =>
    fields ?? {
      client_assertion_type: assertionType,
      client_assertion: await flow.gatewayServer.assert(address),
    };

  const post = async (address: string, form: Fields) =>
    flow.http.handle(
      new Request(address, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams(form),
      }),
    );

  /** Asks for the stream after `after`, and answers a refusal's status and body. */
  const askStream = async (after: string, fields?: Fields) => {
    const answer = await post(streamAddress, {
      after,
      ...(await credentialsOf(streamAddress, fields)),
    });
    return { status: answer.status, body: (await answer.json()) as Record<string, unknown> };
  };

  /**
   * Reads the stream after `after` until `count` records came or it waited `streamWaitMs`, then
   * stops it; `during` runs once the stream is open.
   */
  const readStream = async (
    after: number | 'head',
    count: number,
    during: () => Promise<unknown> = () => Promise.resolve(),
  ) => {
    const answer = await post(streamAddress, {
      after: String(after),
      ...(await credentialsOf(streamAddress, undefined)),
    });
    if (answer.body === null) throw new Error(`the stream answered ${String(answer.status)}`);
    const reader = answer.body.getReader();
    const decoder = new TextDecoder();
    const records: PuniFeedRecord[] = [];
    let rest = '';
    const timeout: Promise<'timeout'> = Bun.sleep(streamWaitMs).then(() => 'timeout' as const);
    const doing = during();
    while (records.length < count) {
      const chunk = await Promise.race([reader.read(), timeout]);
      if (chunk === 'timeout' || chunk.done) break;
      const bytes: unknown = chunk.value;
      if (!(bytes instanceof Uint8Array))
        throw new Error('the stream sent something other than bytes');
      const split = splitLines(rest + decoder.decode(bytes));
      records.push(...split.records);
      rest = split.rest;
    }
    await reader.cancel();
    await doing;
    return {
      status: answer.status,
      type: answer.headers.get('content-type'),
      after: answer.headers.get('puni-feed-after'),
      records,
    };
  };

  /** Asks for the topic's records after `after`, as a resume does. */
  const readTopic = async (topic: string, after: number) => {
    const answer = await post(topicAddress, {
      topic,
      after: String(after),
      ...(await credentialsOf(topicAddress, undefined)),
    });
    return { status: answer.status, body: (await answer.json()) as Record<string, unknown> };
  };

  return {
    ...flow,
    streamAddress,
    askStream,
    readStream,
    readTopic,
    /** From now on the clock reads `at`. */
    moveClockTo: (at: Date) => {
      movedTo = at;
    },
  };
}
