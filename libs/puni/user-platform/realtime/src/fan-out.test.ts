import { describe, expect, test } from 'bun:test';
import type {
  PuniFeedRecord,
  PuniServerFrame,
  PuniTopic,
} from '@puni-monorepo/user-platform-contracts';

const organization = 'org_acme';
const topic = `org:${organization}/members` as PuniTopic;
const otherTopic = `org:${organization}/rollout`;
const windowMilliseconds = 2000;

type PuniFakeVerification = Awaited<
  ReturnType<Parameters<typeof import('./admission').createGateway>[0]['recheckSocket']>
>;

const live: PuniFakeVerification = {
  principal: { subProfile: 'user', person: 'person_ada', organization },
};
const refusalOf = (
  reason: 'grant-inactive' | 'auth-unavailable',
  detail: string,
): PuniFakeVerification => ({ refusal: { reason, detail } });

/** A token as auth signs one, unsigned here: the gateway reads its claims before the verifier. */
function tokenOf(grant: string): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const exp = Math.floor(Date.now() / 1000) + 300;
  const claims = { sub: 'person_ada', org_id: organization, puni_grant: grant, exp };
  return `${encode({ alg: 'EdDSA' })}.${encode(claims)}.c2lnbmF0dXJl`;
}

/** A membership event of the topic, as auth's feed record. */
function recordOf(sequence: number, about = topic): PuniFeedRecord {
  return {
    topic: about,
    sequence,
    cursor: sequence,
    at: '2026-12-16T10:00:00.000Z',
    kind: 'membership-changed',
    payload: { person: 'person_bo', role: 'admin' },
  };
}

function grantRevokedOf(cursor: number, grants: readonly string[]): PuniFeedRecord {
  return {
    topic: `org:${organization}/delegations`,
    sequence: cursor,
    cursor,
    at: '2026-12-16T10:00:00.000Z',
    kind: 'grant-revoked',
    payload: { grants },
  } as PuniFeedRecord;
}

/** A gateway over fake checks whose answers the test sets, on a clock it moves. */
async function openFakeGateway({
  forwardCommand = () => Promise.resolve({ outcome: 'done' as const }),
}: {
  readonly forwardCommand?: () => Promise<{ readonly outcome: 'done' }>;
} = {}) {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { answerMessage, createGateway, openSocket } = await import('./admission');
  let now = new Date('2026-12-16T10:00:00.000Z');
  let recheck = () => Promise.resolve(live);
  let unique = 0;
  const failures: string[] = [];
  const gateway = createGateway({
    verifyAuthFrame: () => Promise.resolve(live),
    verifyLaterFrame: () => Promise.resolve(live),
    recheckSocket: () => recheck(),
    windowMilliseconds,
    readTopic: () => Promise.resolve({ outcome: 'events', events: [] }),
    forwardCommand,
    ids: {
      unique: () => {
        unique += 1;
        return `nonce-${String(unique)}`;
      },
    },
    clock: { now: () => now },
    socketAddress: 'https://gw.example.test/socket',
    logFailure: (what) => {
      failures.push(what);
    },
  });
  /** A socket admitted by a token of `grant`, subscribed to `topics`, its earlier frames taken. */
  const admit = async (grant: string, topics: readonly string[] = []) => {
    const connection = `connection-${grant}-${String(gateway.sockets.size)}`;
    const frames: PuniServerFrame[] = [];
    const closed: string[] = [];
    openSocket(gateway, {
      connection,
      send: (frame) => {
        frames.push(frame);
      },
      close: (name) => {
        closed.push(name);
      },
    });
    await answerMessage(
      gateway,
      connection,
      JSON.stringify({ type: 'auth', token: tokenOf(grant) }),
    );
    for (const named of topics) {
      await answerMessage(gateway, connection, JSON.stringify({ type: 'subscribe', topic: named }));
    }
    frames.length = 0;
    return { frames, closed };
  };
  return {
    gateway,
    admit,
    failures,
    moveClockBy: (milliseconds: number) => {
      now = new Date(now.getTime() + milliseconds);
    },
    answerRechecks: (answer: () => Promise<PuniFakeVerification>) => {
      recheck = answer;
    },
  };
}

/** A reader that answers each stream asked from `streams`, in turn, keeping each cursor asked. */
function createReader(
  streams: readonly ((cursor: number | 'head') => Promise<import('./fan-out').PuniFeedStream>)[],
) {
  const asked: (number | 'head')[] = [];
  const stopped: number[] = [];
  return {
    asked,
    stopped,
    streamAfter: (cursor: number | 'head') => {
      asked.push(cursor);
      const next = streams[asked.length - 1] ?? streams.at(-1);
      if (next === undefined) throw new Error('the test gave the reader no stream');
      return next(cursor);
    },
    records: (
      records: readonly PuniFeedRecord[],
      { breaks, after }: { breaks: 'breaks' | 'ends'; after: number },
    ) =>
      Promise.resolve({
        outcome: 'records' as const,
        after,
        records: (async function* streamed() {
          await Promise.resolve();
          yield* records;
          if (breaks === 'breaks') throw new Error('the connection to auth was reset');
        })(),
        stop: () => {
          stopped.push(after);
        },
      }),
  };
}

const eventSequences = (frames: readonly PuniServerFrame[]) =>
  frames.flatMap((frame) => (frame.type === 'event' ? [frame.sequence] : []));

describe("[p10] the feed's fan-out", () => {
  test('hands an event to every socket subscribed to its topic and to no other, without the cursor', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { fanOutRecord } = await import('./fan-out');
    const fake = await openFakeGateway();
    const first = await fake.admit('grant_self_ada', [topic]);
    const second = await fake.admit('grant_self_bo', [topic, otherTopic]);
    const elsewhere = await fake.admit('grant_self_cy', [otherTopic]);
    fanOutRecord(fake.gateway, recordOf(1));
    const event: PuniServerFrame = {
      type: 'event',
      topic,
      sequence: 1,
      at: '2026-12-16T10:00:00.000Z',
      kind: 'membership-changed',
      payload: { person: 'person_bo', role: 'admin' },
    };
    expect(first.frames).toEqual([event]);
    expect(second.frames).toEqual([event]);
    expect(elsewhere.frames).toEqual([]);
  });

  test('closes with grant-revoked every socket of a grant auth revoked, whatever it is subscribed to', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { fanOutRecord } = await import('./fan-out');
    const fake = await openFakeGateway();
    const revoked = await fake.admit('grant_agent_notes');
    const child = await fake.admit('grant_agent_child', [topic]);
    const kept = await fake.admit('grant_agent_other');
    fanOutRecord(fake.gateway, grantRevokedOf(1, ['grant_agent_notes', 'grant_agent_child']));
    expect(revoked.closed).toEqual(['grant-revoked']);
    expect(child.closed).toEqual(['grant-revoked']);
    expect(kept.closed).toEqual([]);
    expect(fake.gateway.sockets.size).toBe(1);
  });

  test("starts at auth's head and reads the feed again from its last cursor after a stream breaks or ends, fanning out each record once", async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { createFeedTail, stopTail, tailFeed } = await import('./fan-out');
    const fake = await openFakeGateway();
    const socket = await fake.admit('grant_self_ada', [topic]);
    const tail = createFeedTail();
    const reader = createReader([
      () => reader.records([recordOf(1), recordOf(2)], { breaks: 'breaks', after: 0 }),
      () => reader.records([recordOf(3)], { breaks: 'ends', after: 2 }),
      () => {
        stopTail(tail);
        return reader.records([], { breaks: 'ends', after: 3 });
      },
    ]);
    let pauses = 0;
    await tailFeed(fake.gateway, tail, {
      reader,
      pause: () => {
        pauses += 1;
        return Promise.resolve();
      },
    });
    expect(reader.asked).toEqual(['head', 2, 3]);
    expect(eventSequences(socket.frames)).toEqual([1, 2, 3]);
    expect(pauses).toBe(1);
    expect(fake.failures).toEqual(["the event feed's stream broke; it is read again"]);
  });

  test("where auth pruned past its cursor, tells each subscribed socket resume-too-old and goes on from auth's head", async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { createFeedTail, stopTail, tailFeed } = await import('./fan-out');
    const fake = await openFakeGateway();
    const socket = await fake.admit('grant_self_ada', [topic]);
    const tail = createFeedTail();
    tail.cursor = 5;
    const head = 41;
    const reader = createReader([
      () => Promise.resolve({ outcome: 'resume-too-old' as const }),
      () =>
        Promise.resolve({
          outcome: 'records' as const,
          after: head,
          records: (async function* streamed() {
            yield await Promise.resolve(recordOf(42));
            stopTail(tail);
          })(),
          stop: () => undefined,
        }),
    ]);
    await tailFeed(fake.gateway, tail, { reader, pause: () => Promise.resolve() });
    expect(reader.asked).toEqual([5, 'head']);
    expect(socket.frames[0]).toEqual({ type: 'resume-too-old', topic });
    expect(eventSequences(socket.frames)).toEqual([42]);
    expect(tail.cursor).toBe(42);
  });

  test('goes on from the cursor auth names for head while a stream from there brings nothing', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { createFeedTail, stopTail, tailFeed } = await import('./fan-out');
    const fake = await openFakeGateway();
    const tail = createFeedTail();
    const reader = createReader([
      () => reader.records([], { breaks: 'ends', after: 17 }),
      () => {
        stopTail(tail);
        return reader.records([], { breaks: 'ends', after: 17 });
      },
    ]);
    await tailFeed(fake.gateway, tail, { reader, pause: () => Promise.resolve() });
    expect(reader.asked).toEqual(['head', 17]);
  });
});

describe('[p10] the backstop', () => {
  test('closes with grant-revoked a socket whose grant auth answers inactive, and keeps one whose grant lives', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { recheckSockets } = await import('./fan-out');
    const fake = await openFakeGateway();
    const revoked = await fake.admit('grant_agent_notes');
    const kept = await fake.admit('grant_self_ada');
    fake.answerRechecks(() => Promise.resolve(live));
    await recheckSockets(fake.gateway);
    expect([...revoked.closed, ...kept.closed]).toEqual([]);

    let asked = 0;
    fake.answerRechecks(() => {
      asked += 1;
      return Promise.resolve(
        asked === 1 ? refusalOf('grant-inactive', 'auth answers the token inactive') : live,
      );
    });
    await recheckSockets(fake.gateway);
    expect(revoked.closed).toEqual(['grant-revoked']);
    expect(kept.closed).toEqual([]);
  });

  test('keeps a socket while auth has not answered for less than the window, and closes it with auth-unreachable past it', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { recheckSockets } = await import('./fan-out');
    const fake = await openFakeGateway();
    const socket = await fake.admit('grant_self_ada');
    fake.answerRechecks(() =>
      Promise.resolve(refusalOf('auth-unavailable', 'auth did not answer the introspection')),
    );
    fake.moveClockBy(windowMilliseconds - 1);
    await recheckSockets(fake.gateway);
    expect(socket.closed).toEqual([]);
    fake.moveClockBy(1);
    await recheckSockets(fake.gateway);
    expect(socket.closed).toEqual(['auth-unreachable']);
  });

  test("closes a revoked grant's socket at once while a frame of it still waits for an answer", async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { recheckSockets } = await import('./fan-out');
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { answerMessage } = await import('./admission');
    const fake = await openFakeGateway({ forwardCommand: () => new Promise(() => undefined) });
    const socket = await fake.admit('grant_agent_notes');
    const command = { type: 'command', id: 'c-1', command: 'revoke-delegation', grant: 'grant_x' };
    void answerMessage(fake.gateway, 'connection-grant_agent_notes-0', JSON.stringify(command));
    fake.answerRechecks(() =>
      Promise.resolve(refusalOf('grant-inactive', 'auth answers the token inactive')),
    );
    await recheckSockets(fake.gateway);
    expect(socket.closed).toEqual(['grant-revoked']);
  });

  test('asks once for a socket whose last recheck is still waiting for auth', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { recheckSockets } = await import('./fan-out');
    const fake = await openFakeGateway();
    await fake.admit('grant_self_ada');
    let asked = 0;
    let answer: ((given: PuniFakeVerification) => void) | undefined;
    fake.answerRechecks(
      () =>
        new Promise((resolve) => {
          asked += 1;
          answer = resolve;
        }),
    );
    const first = recheckSockets(fake.gateway);
    const second = recheckSockets(fake.gateway);
    await second;
    answer?.(live);
    await first;
    expect(asked).toBe(1);
  });
});
