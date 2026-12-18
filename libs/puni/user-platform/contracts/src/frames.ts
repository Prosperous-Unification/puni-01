import { type } from 'arktype';
import { isSyntaxError, type PuniValueOrProblem } from '@puni-monorepo/shared-failures';
import { grantId } from './grant-id';
import { namedErrorBody } from './named-error';
import { problemOf } from './problem-text';
import { topic, topicEvent, topicPartsOf } from './topics';

/**
 * Why the gateway closed a socket, in the range RFC 6455 leaves to applications. An origin other
 * than the fe's and a token in the URL are refused at the upgrade, before there is a socket.
 */
export const closeCodes = {
  'auth-deadline': 4001,
  'auth-refused': 4003,
  'token-expired': 4004,
  'grant-revoked': 4010,
  'auth-unreachable': 4011,
} as const;

export type PuniCloseName = keyof typeof closeCodes;

function isCloseName(name: string): name is PuniCloseName {
  return Object.hasOwn(closeCodes, name);
}

const closeNames = Object.keys(closeCodes).filter(isCloseName);
const closeCode = type.enumerated(...Object.values(closeCodes));

export function closeNameOf(code: number): PuniValueOrProblem<PuniCloseName> {
  const known = closeCode(code);
  const name =
    known instanceof type.errors ? undefined : closeNames.find((n) => closeCodes[n] === known);
  if (name !== undefined) return { value: name };
  const knownCodes = closeNames.map((n) => `${String(closeCodes[n])} ${n}`).join(', ');
  return { problem: `${String(code)} is no close code of the gateway; known: ${knownCodes}` };
}

const sequence = '0 <= number.integer <= 9007199254740991';
const commandId = 'string > 0';

function isSequencesByTopic(value: object): boolean {
  return (
    !Array.isArray(value) &&
    Object.keys(value).every((key) => topicPartsOf(key).value !== undefined)
  );
}

const sequencesByTopic = type({ '[string]': sequence }).narrow(
  (points, context) => isSequencesByTopic(points) || context.mustBe('sequences by topic'),
);

const clientFrame = type({
  '+': 'delete',
  type: "'auth'",
  token: 'string > 0',
  // Over the nonce the gateway sent last; only for a DPoP-bound token.
  'dpop?': 'string > 0',
})
  .or({ '+': 'delete', type: "'subscribe' | 'unsubscribe'", topic })
  // The last sequence the client holds of each topic; 0 for none yet.
  .or({ '+': 'delete', type: "'resume'", points: sequencesByTopic })
  .or({ '+': 'delete', type: "'ping'" })
  .or({
    '+': 'delete',
    type: "'command'",
    id: commandId,
    command: "'revoke-delegation'",
    grant: grantId,
  });

export type PuniClientFrame = typeof clientFrame.infer;

const presentConnection = type({ connection: 'string > 0', person: 'string > 0' });

const serverFrame = type({ type: "'nonce'", nonce: 'string > 0' })
  .or({ type: "'authenticated'", expiresAt: 'string.date.iso' })
  .or({ type: "'subscribed' | 'unsubscribed' | 'resume-too-old'", topic })
  .or(topicEvent.and({ type: "'event'" }))
  // Sent after the replayed events, so a client never counts past one it has not been handed.
  .or({ type: "'resumed'", replayed: sequencesByTopic })
  .or({ type: "'presence'", topic, connections: presentConnection.array() })
  .or({ type: "'command-done'", id: commandId })
  .or(namedErrorBody.and({ type: "'command-refused'", id: commandId }))
  .or({
    type: "'refused'",
    error: "'invalid-frame' | 'not-authenticated' | 'topic-forbidden'",
    error_description: 'string > 0',
    'topic?': topic,
  })
  .or({ type: "'pong'" });

export type PuniServerFrame = typeof serverFrame.infer;

export function frameText(frame: PuniClientFrame | PuniServerFrame): string {
  return JSON.stringify(frame);
}

function readFrame<Frame>(
  text: string,
  judge: (received: unknown) => Frame | InstanceType<typeof type.errors>,
): PuniValueOrProblem<Frame> {
  let received: unknown;
  try {
    received = JSON.parse(text);
  } catch (cause) {
    if (!isSyntaxError(cause)) throw cause;
    return { problem: 'a frame must be one JSON object' };
  }
  const frame = judge(received);
  return frame instanceof type.errors ? { problem: problemOf(frame) } : { value: frame };
}

export function readClientFrame(text: string): PuniValueOrProblem<PuniClientFrame> {
  return readFrame(text, clientFrame);
}

export function readServerFrame(text: string): PuniValueOrProblem<PuniServerFrame> {
  return readFrame(text, serverFrame);
}

/** The gateway's answer to a frame it could not read; the socket stays open. */
export function invalidFrameRefusalOf(problem: string): PuniServerFrame {
  return { type: 'refused', error: 'invalid-frame', error_description: problem };
}
