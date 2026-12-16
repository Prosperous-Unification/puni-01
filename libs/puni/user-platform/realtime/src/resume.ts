import {
  organizationStreamPermissions,
  type PuniFeedRecord,
  type PuniServerFrame,
  type PuniTopic,
  topicPartsOf,
} from '@puni-monorepo/user-platform-contracts';
import {
  type PuniPermission,
  type PuniTarget,
  targetOf,
} from '@puni-monorepo/user-platform-domain';
import { isPerson, type PuniCheckOutcome } from './verification';

export type PuniEventFrame = Extract<PuniServerFrame, { readonly type: 'event' }>;

/** Auth's answer to a read of one topic's events after a sequence. */
type PuniTopicRead =
  | { readonly outcome: 'events'; readonly events: readonly PuniFeedRecord[] }
  | { readonly outcome: 'resume-too-old' };

export type PuniReadTopic = (topic: PuniTopic, after: number) => Promise<PuniTopicRead>;

/**
 * Per topic of one socket, the last sequence it was handed, and the live events held back while
 * the topic resumes, so that each event reaches it once and in order.
 */
export interface PuniTopicDelivery {
  readonly handed: Map<PuniTopic, number>;
  readonly heldBack: Map<PuniTopic, PuniEventFrame[]>;
}

export function createTopicDelivery(): PuniTopicDelivery {
  return { handed: new Map(), heldBack: new Map() };
}

export function eventFrameOf(record: PuniFeedRecord): PuniEventFrame {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- it orders every topic's events, which no socket is told
  const { cursor, ...event } = record;
  return { type: 'event', ...event };
}

/** Sends `frame` unless the socket holds it already; holds it back while its topic resumes. */
export function handEvent(
  delivery: PuniTopicDelivery,
  frame: PuniEventFrame,
  send: (frame: PuniServerFrame) => void,
): void {
  const held = delivery.heldBack.get(frame.topic);
  if (held !== undefined) {
    held.push(frame);
    return;
  }
  if (frame.sequence <= (delivery.handed.get(frame.topic) ?? 0)) return;
  delivery.handed.set(frame.topic, frame.sequence);
  send(frame);
}

export function forgetTopic(delivery: PuniTopicDelivery, topic: PuniTopic): void {
  delivery.handed.delete(topic);
  delivery.heldBack.delete(topic);
}

interface PuniAction {
  readonly permission: PuniPermission;
  readonly target: PuniTarget;
}

/**
 * An organization's topic opens by the permission of the HTTP read it follows, on the organization;
 * a person's topics only to that person's own socket. `check` answers nothing where it closed the
 * socket.
 */
export async function topicVerdictOf(
  topic: PuniTopic,
  {
    check,
    liveness,
  }: {
    readonly check: (
      action: PuniAction,
    ) => Promise<Exclude<PuniCheckOutcome, { readonly kind: 'refused' }> | undefined>;
    readonly liveness: PuniAction;
  },
): Promise<'allowed' | 'forbidden' | 'closed'> {
  const parts = topicPartsOf(topic).value;
  if (parts === undefined) return 'forbidden';
  if (parts.scope === 'organization') {
    const target = targetOf(`org:${parts.organization}`).value;
    if (target === undefined) return 'forbidden';
    const permission = organizationStreamPermissions[parts.stream];
    const outcome = await check({ permission, target });
    if (outcome === undefined) return 'closed';
    return outcome.kind === 'verified' ? 'allowed' : 'forbidden';
  }
  const outcome = await check(liveness);
  if (outcome === undefined) return 'closed';
  const isOwn =
    outcome.kind === 'verified' &&
    isPerson(outcome.principal) &&
    outcome.principal.person === parts.person;
  return isOwn ? 'allowed' : 'forbidden';
}

/** A socket as a resume sees it. */
export interface PuniResumingSocket {
  readonly delivery: PuniTopicDelivery;
  readonly socket: { send(frame: PuniServerFrame): void };
  readonly isClosed: boolean;
}

/** What a resume asks of the gateway; `verdictOf` answers `closed` where checking closed the socket. */
export interface PuniResumeSteps {
  verdictOf(topic: PuniTopic): Promise<'allowed' | 'forbidden' | 'closed'>;
  subscribe(topic: PuniTopic): void;
  refuse(topic: PuniTopic): void;
  readonly readTopic: PuniReadTopic;
}

/** Replays `read` after `point`, then what came live meanwhile, each once. */
function replayTopic(
  { delivery, socket }: PuniResumingSocket,
  { topic, point, read }: { topic: PuniTopic; point: number; read: PuniTopicRead },
  held: readonly PuniEventFrame[],
): void {
  const send = (frame: PuniServerFrame) => {
    socket.send(frame);
  };
  if (read.outcome === 'resume-too-old') {
    delivery.handed.delete(topic);
    socket.send({ type: 'resume-too-old', topic });
  } else {
    delivery.handed.set(topic, point);
    for (const record of read.events) handEvent(delivery, eventFrameOf(record), send);
  }
  for (const frame of held) handEvent(delivery, frame, send);
}

/**
 * Resumes each topic of `points`, the last sequence the client holds of each, from auth's feed,
 * whichever gateway the client was on before: a topic the socket's grant does not open is refused,
 * and one it opens is subscribed first, its live events held back, then sent its events after the
 * point in order, then those held back that it did not get by the read. A point the feed was pruned
 * past gets `resume-too-old`, so the client reads its state again. `resumed` comes last and names
 * the sequence each replayed topic now stands at.
 */
export async function resumeTopics(
  resuming: PuniResumingSocket,
  points: Readonly<Record<string, number>>,
  steps: PuniResumeSteps,
): Promise<'resumed' | 'closed'> {
  const { delivery, socket } = resuming;
  const replayed: Record<PuniTopic, number> = {};
  for (const [key, point] of Object.entries(points)) {
    const topic = topicPartsOf(key).value?.topic;
    if (topic === undefined) continue;
    const verdict = await steps.verdictOf(topic);
    if (verdict === 'closed') return 'closed';
    if (verdict === 'forbidden') {
      steps.refuse(topic);
      continue;
    }
    delivery.heldBack.set(topic, []);
    steps.subscribe(topic);
    // Where the read fails, the gateway closes the socket, held events and all.
    const read = await steps.readTopic(topic, point);
    if (resuming.isClosed) return 'closed';
    const held = delivery.heldBack.get(topic) ?? [];
    delivery.heldBack.delete(topic);
    replayTopic(resuming, { topic, point, read }, held);
    const handed = delivery.handed.get(topic);
    if (handed !== undefined) replayed[topic] = handed;
  }
  socket.send({ type: 'resumed', replayed });
  return 'resumed';
}
