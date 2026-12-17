import type { PuniFeedRecord } from '@puni-monorepo/user-platform-contracts';
import { closeSocket, type PuniGateway } from './admission';
import { eventFrameOf, forgetTopic, handEvent } from './resume';
import { subscribersOf } from './subscriptions';
import { livenessPermission, outcomeOf } from './verification';

/** Auth's stream of every topic's records after a cursor, in the order they committed. */
export type PuniFeedStream =
  | {
      readonly outcome: 'records';
      /** The cursor the records come after: the one asked, or auth's last for `head`. */
      readonly after: number;
      readonly records: AsyncIterable<PuniFeedRecord>;
      stop(): void;
    }
  | { readonly outcome: 'resume-too-old' };

export interface PuniFeedReader {
  streamAfter(cursor: number | 'head'): Promise<PuniFeedStream>;
}

/**
 * Where a gateway's reading of the feed stands; `stopTail` ends it. A gateway starts at auth's
 * `head`: it has no socket yet that could have missed an event, and a socket that resumes reads its
 * topics' past from the feed itself.
 */
export interface PuniFeedTail {
  cursor: number | 'head';
  isStopped: boolean;
  stream: { stop(): void } | undefined;
}

export function createFeedTail(): PuniFeedTail {
  return { cursor: 'head', isStopped: false, stream: undefined };
}

const hasStopped = (tail: PuniFeedTail) => tail.isStopped;

export function stopTail(tail: PuniFeedTail): void {
  tail.isStopped = true;
  tail.stream?.stop();
}

/**
 * Hands the record's event to each socket subscribed to its topic, and closes, with
 * `grant-revoked`, every socket of a grant it revokes, whatever it is subscribed to.
 */
export function fanOutRecord(gateway: PuniGateway, record: PuniFeedRecord): void {
  const frame = eventFrameOf(record);
  for (const connection of subscribersOf(gateway.subscriptions, frame.topic)) {
    const state = gateway.sockets.get(connection);
    if (state === undefined || state.isClosed) continue;
    handEvent(state.delivery, frame, (sent) => {
      state.socket.send(sent);
    });
  }
  if (record.kind === 'grant-revoked') closeSocketsOfGrants(gateway, record.payload.grants);
}

/**
 * The feed was pruned past the tail: each subscribed socket may have missed events, so it is told
 * `resume-too-old` for each topic and reads its state again, and the tail goes on from auth's
 * `head`. A grant revoked meanwhile is closed by the backstop.
 */
function catchUp(gateway: PuniGateway, tail: PuniFeedTail): void {
  for (const [connection, topics] of gateway.subscriptions.topicsByConnection) {
    const state = gateway.sockets.get(connection);
    if (state === undefined) continue;
    for (const topic of topics) {
      forgetTopic(state.delivery, topic);
      state.socket.send({ type: 'resume-too-old', topic });
    }
  }
  tail.cursor = 'head';
}

/** Fans out what one opened stream brings; whether it brought any record. */
async function fanOutStream(
  gateway: PuniGateway,
  tail: PuniFeedTail,
  records: AsyncIterable<PuniFeedRecord>,
): Promise<'records' | 'none'> {
  let brought: 'records' | 'none' = 'none';
  for await (const record of records) {
    brought = 'records';
    tail.cursor = record.cursor;
    fanOutRecord(gateway, record);
  }
  return brought;
}

/**
 * Tails auth's feed from the tail's cursor until `stopTail`, and fans out each record. A stream that
 * ends is opened again from the last cursor, and one that breaks after `pause`, so no record is
 * missed and none fanned out twice.
 */
export async function tailFeed(
  gateway: PuniGateway,
  tail: PuniFeedTail,
  { reader, pause }: { readonly reader: PuniFeedReader; readonly pause: () => Promise<void> },
): Promise<void> {
  while (!tail.isStopped) {
    try {
      const opened = await reader.streamAfter(tail.cursor);
      if (opened.outcome === 'resume-too-old') {
        catchUp(gateway, tail);
        continue;
      }
      tail.cursor = opened.after;
      tail.stream = opened;
      if (hasStopped(tail)) opened.stop();
      else if ((await fanOutStream(gateway, tail, opened.records)) === 'none') await pause();
    } catch (cause) {
      if (hasStopped(tail)) return;
      gateway.options.logFailure("the event feed's stream broke; it is read again", cause);
      await pause();
    } finally {
      tail.stream = undefined;
    }
  }
}

/** Closes every socket admitted by one of `grants`, which auth revoked. */
function closeSocketsOfGrants(gateway: PuniGateway, grants: readonly string[]): void {
  for (const state of gateway.sockets.values()) {
    const grant = state.admission?.grant;
    if (grant === undefined || !grants.includes(grant)) continue;
    closeSocket(gateway, state, 'grant-revoked', `auth revoked the grant ${grant}`);
  }
}

/**
 * Asks auth anew whether the socket's grant lives, beside its frames and not behind them, so frames
 * still waiting for an answer do not hold back its closing; one still waiting to be asked is not
 * asked twice.
 */
async function recheckSocket(gateway: PuniGateway, connection: string): Promise<void> {
  const state = gateway.sockets.get(connection);
  const admission = state?.admission;
  if (state === undefined || admission === undefined || state.isRechecking) return;
  state.isRechecking = true;
  try {
    const { request, target, expiresAt } = admission;
    const verification = await gateway.options.recheckSocket(request, livenessPermission, target);
    // A new auth frame replaced the token meanwhile: the next recheck asks about that one.
    if (state.isClosed || state.admission !== admission) return;
    const now = gateway.options.clock.now();
    const outcome = outcomeOf(verification, { expiresAt, now });
    if (outcome.kind !== 'refused') {
      state.confirmedAt = now;
      return;
    }
    const unansweredMs = now.getTime() - state.confirmedAt.getTime();
    if (outcome.name === 'auth-unreachable' && unansweredMs < gateway.options.windowMilliseconds) {
      return;
    }
    closeSocket(gateway, state, outcome.name, outcome.reason);
  } catch (cause) {
    gateway.options.logFailure("a socket's recheck failed", cause);
    closeSocket(
      gateway,
      state,
      'auth-unreachable',
      'the gateway could not ask auth about the socket',
    );
  } finally {
    state.isRechecking = false;
  }
}

/**
 * The backstop to a revocation whose event the gateway never reads: every admitted socket is
 * checked anew by auth, and closed where its grant has ended, its token expired, or auth has not
 * answered for the window. Run at least twice each window, it closes a revoked grant's socket
 * within the window, whatever frames of it still wait for an answer.
 */
export async function recheckSockets(gateway: PuniGateway): Promise<void> {
  await Promise.all(
    [...gateway.sockets.keys()].map((connection) => recheckSocket(gateway, connection)),
  );
}
