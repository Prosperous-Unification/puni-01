import { decodeJwt, errors } from 'jose';
import {
  invalidFrameRefusalOf,
  organizationStreamPermissions,
  organizationTopicOf,
  type PuniClientFrame,
  type PuniServerFrame,
  type PuniTopic,
  readClientFrame,
  topicPartsOf,
} from '@puni-monorepo/user-platform-contracts';
import {
  type PuniPermission,
  type PuniTarget,
  targetOf,
} from '@puni-monorepo/user-platform-domain';
import type { PuniClock, PuniIds } from '@puni-monorepo/user-platform-ports';
import {
  createPresence,
  enterPresence,
  leavePresence,
  presentConnectionsOf,
  type PuniPresence,
} from './presence';
import {
  addSubscription,
  createSubscriptions,
  type PuniSubscriptions,
  removeSubscription,
  removeSubscriptionsOf,
  subscribersOf,
} from './subscriptions';
import {
  isPerson,
  livenessPermission,
  outcomeOf,
  type PuniCheckOutcome,
  type PuniCloseName,
  type PuniSocketCheck,
  type PuniSocketRequest,
} from './verification';
type PuniAuthFrame = Extract<PuniClientFrame, { readonly type: 'auth' }>;
/** A message the contract does not read as a client frame, with why. */
interface PuniUnreadFrame {
  readonly type: 'unread';
  readonly problem: string;
}
type PuniLaterFrame = Exclude<PuniClientFrame, PuniAuthFrame> | PuniUnreadFrame;

export interface PuniGatewayOptions {
  readonly verifyAuthFrame: PuniSocketCheck;
  /** As `verifyAuthFrame`, for the request an auth frame presented, proof and all, presented again. */
  readonly verifyLaterFrame: PuniSocketCheck;
  readonly ids: PuniIds;
  readonly clock: PuniClock;
  /** The gateway's origin and the socket's path, which a DPoP proof names, with the method GET. */
  readonly socketAddress: string;
  readonly logFailure: (what: string, cause: unknown) => void;
}

export interface PuniGatewaySocket {
  readonly connection: string;
  send(frame: PuniServerFrame): void;
  close(name: PuniCloseName, reason: string): void;
}

interface PuniAdmission {
  readonly request: PuniSocketRequest;
  readonly grant: string;
  /** The organization the token names, as a target: its grant's, or the verifier refuses it. */
  readonly target: PuniTarget;
  readonly expiresAt: Date;
}

interface PuniSocketState {
  readonly socket: PuniGatewaySocket;
  /** The nonce the next auth frame's DPoP proof is made over; each is taken once. */
  nonce: string;
  admission: PuniAdmission | undefined;
  isClosed: boolean;
  queue: Promise<void>;
}

export interface PuniGateway {
  readonly options: PuniGatewayOptions;
  readonly sockets: Map<string, PuniSocketState>;
  readonly subscriptions: PuniSubscriptions;
  readonly presence: PuniPresence;
}

const mostCloseReasonBytes = 123;

const livenessCheckOf = ({ target }: PuniAdmission) => ({ permission: livenessPermission, target });

const organizationTargetOf = (organization: string) => targetOf(`org:${organization}`).value;

export function createGateway(options: PuniGatewayOptions): PuniGateway {
  return {
    options,
    sockets: new Map(),
    subscriptions: createSubscriptions(),
    presence: createPresence(),
  };
}

function closeReasonOf(text: string): string {
  const encoder = new TextEncoder();
  let reason = text;
  while (encoder.encode(reason).length > mostCloseReasonBytes) reason = reason.slice(0, -1);
  return reason;
}

function sendPresence(gateway: PuniGateway, organization: string): void {
  const topic = organizationTopicOf(organization, 'presence').value;
  if (topic === undefined) return;
  const connections = [...presentConnectionsOf(gateway.presence, organization)];
  for (const connection of subscribersOf(gateway.subscriptions, topic)) {
    gateway.sockets.get(connection)?.socket.send({ type: 'presence', topic, connections });
  }
}

function forgetSocket(gateway: PuniGateway, state: PuniSocketState): void {
  const { connection } = state.socket;
  state.isClosed = true;
  gateway.sockets.delete(connection);
  removeSubscriptionsOf(gateway.subscriptions, connection);
  const organization = leavePresence(gateway.presence, connection);
  if (organization !== undefined) sendPresence(gateway, organization);
}

function closeSocket(
  gateway: PuniGateway,
  state: PuniSocketState,
  name: PuniCloseName,
  reason: string,
): void {
  if (state.isClosed) return;
  forgetSocket(gateway, state);
  state.socket.close(name, closeReasonOf(reason));
}

/**
 * Runs `work` after the socket's earlier frames, since Bun hands over a frame before the answer to
 * the one before it is done; nothing runs for a socket that has closed.
 */
function enqueue(
  gateway: PuniGateway,
  connection: string,
  work: (state: PuniSocketState) => Promise<void> | void,
): Promise<void> {
  const state = gateway.sockets.get(connection);
  if (state === undefined) return Promise.resolve();
  const run = async () => {
    if (state.isClosed) return;
    try {
      await work(state);
    } catch (cause) {
      gateway.options.logFailure('a frame could not be answered', cause);
      closeSocket(gateway, state, 'auth-unreachable', 'the gateway could not answer a frame');
    }
  };
  state.queue = state.queue.then(run);
  return state.queue;
}

/** A socket the transport upgraded: it is sent the nonce of its auth frame and admits nothing yet. */
export function openSocket(gateway: PuniGateway, socket: PuniGatewaySocket): void {
  const nonce = gateway.options.ids.unique();
  const state = { socket, nonce, admission: undefined, isClosed: false, queue: Promise.resolve() };
  gateway.sockets.set(socket.connection, state);
  socket.send({ type: 'nonce', nonce });
}

/** The client closed the socket, or it broke. */
export function releaseSocket(gateway: PuniGateway, connection: string): void {
  const state = gateway.sockets.get(connection);
  if (state !== undefined) forgetSocket(gateway, state);
}

/** Closes the socket where no auth frame admitted it; one that came before is answered first. */
export function closeIfUnadmitted(gateway: PuniGateway, connection: string): Promise<void> {
  return enqueue(gateway, connection, (state) => {
    if (state.admission !== undefined) return;
    closeSocket(gateway, state, 'auth-deadline', 'no auth frame admitted the socket in time');
  });
}

/** The organization, expiry and grant a token names; read before the verifier proves them. */
function namedFactsOf(token: string) {
  let claims: ReturnType<typeof decodeJwt>;
  try {
    claims = decodeJwt(token);
  } catch (cause) {
    if (!(cause instanceof errors.JOSEError)) throw cause;
    return undefined;
  }
  const { org_id: organization, exp, puni_grant: grant } = claims;
  if (typeof organization !== 'string' || typeof exp !== 'number' || typeof grant !== 'string') {
    return undefined;
  }
  const target = organizationTargetOf(organization);
  return target === undefined ? undefined : { target, grant, expiresAt: new Date(exp * 1000) };
}

/** Only these reach a header: anything else in an auth frame is no token or proof of auth's. */
const tokenText = /^[\w.~+/-]+=*$/u;
const proofText = /^[\w-]+\.[\w-]+\.[\w-]+$/u;

function requestOf(gateway: PuniGateway, frame: PuniAuthFrame, nonce: string): PuniSocketRequest {
  const scheme = frame.dpop === undefined ? 'Bearer' : 'DPoP';
  const headers = new Headers({ authorization: `${scheme} ${frame.token}` });
  if (frame.dpop !== undefined) headers.set('dpop', frame.dpop);
  return { method: 'GET', url: gateway.options.socketAddress, headers, dpopNonce: nonce };
}

/**
 * Admits the socket by its auth frame, or closes it with the reason. The frame's access token must
 * be one auth signed for the gateway's audience, whose grant lives; a token bound to a key also
 * carries a DPoP proof by that key for GET at the socket's address over the nonce the gateway sent
 * last. The verifier checks it as it checks a request to any resource server, introspection
 * included. An admitted socket is sent its token's expiry and a new nonce; a new auth frame, of the
 * same grant, replaces the token, as one about to expire must be. A self token's socket is present
 * in its organization, by connection, so two tabs are two connections. The upgrade, before this, has
 * refused, whatever path the router gave the socket's route, an origin other than the fe's, a token
 * in the URL and any path but the socket's.
 */
function admitSocket(
  gateway: PuniGateway,
  connection: string,
  frame: PuniAuthFrame,
): Promise<void> {
  return enqueue(gateway, connection, async (state) => {
    const facts = namedFactsOf(frame.token);
    const isPresentable =
      tokenText.test(frame.token) && (frame.dpop === undefined || proofText.test(frame.dpop));
    if (facts === undefined || !isPresentable) {
      closeSocket(gateway, state, 'auth-refused', 'the auth frame carries no access token of auth');
      return;
    }
    const earlier = state.admission;
    if (earlier !== undefined && earlier.grant !== facts.grant) {
      closeSocket(
        gateway,
        state,
        'auth-refused',
        'a new auth frame carries a token of another grant',
      );
      return;
    }
    const request = requestOf(gateway, frame, state.nonce);
    const verification = await gateway.options.verifyAuthFrame(
      request,
      livenessPermission,
      facts.target,
    );
    if (state.isClosed) return;
    const outcome = outcomeOf(verification, { ...facts, now: gateway.options.clock.now() });
    if (outcome.kind === 'refused') {
      closeSocket(gateway, state, outcome.name, outcome.reason);
      return;
    }
    const { grant, target, expiresAt } = facts;
    state.admission = { request, grant, target, expiresAt };
    state.nonce = gateway.options.ids.unique();
    state.socket.send({ type: 'authenticated', expiresAt: expiresAt.toISOString() });
    state.socket.send({ type: 'nonce', nonce: state.nonce });
    if (earlier === undefined && outcome.kind === 'verified' && isPerson(outcome.principal)) {
      const { organization, person } = outcome.principal;
      enterPresence(gateway.presence, { organization, connection, person });
      sendPresence(gateway, organization);
    }
  });
}

/** Checks a later frame by the verifier; where it closes the socket, nothing follows. */
async function checkLaterFrame(
  gateway: PuniGateway,
  state: PuniSocketState,
  admission: PuniAdmission,
  { permission, target }: { readonly permission: PuniPermission; readonly target: PuniTarget },
): Promise<Exclude<PuniCheckOutcome, { readonly kind: 'refused' }> | undefined> {
  const { request, expiresAt } = admission;
  const verification = await gateway.options.verifyLaterFrame(request, permission, target);
  if (state.isClosed) return undefined;
  const outcome = outcomeOf(verification, { expiresAt, now: gateway.options.clock.now() });
  if (outcome.kind !== 'refused') return outcome;
  closeSocket(gateway, state, outcome.name, outcome.reason);
  return undefined;
}

/**
 * An organization's topic opens by the permission of the HTTP read it follows, on the organization;
 * a person's topics only to that person's own socket.
 */
async function topicVerdictOf(
  gateway: PuniGateway,
  state: PuniSocketState,
  admission: PuniAdmission,
  topic: PuniTopic,
): Promise<'allowed' | 'forbidden' | 'closed'> {
  const parts = topicPartsOf(topic).value;
  if (parts === undefined) return 'forbidden';
  if (parts.scope === 'organization') {
    const target = organizationTargetOf(parts.organization);
    if (target === undefined) return 'forbidden';
    const permission = organizationStreamPermissions[parts.stream];
    const outcome = await checkLaterFrame(gateway, state, admission, { permission, target });
    if (outcome === undefined) return 'closed';
    return outcome.kind === 'verified' ? 'allowed' : 'forbidden';
  }
  const outcome = await checkLaterFrame(gateway, state, admission, livenessCheckOf(admission));
  if (outcome === undefined) return 'closed';
  const isOwn =
    outcome.kind === 'verified' &&
    isPerson(outcome.principal) &&
    outcome.principal.person === parts.person;
  return isOwn ? 'allowed' : 'forbidden';
}

function refuseTopic(state: PuniSocketState, topic: PuniTopic): void {
  state.socket.send({
    type: 'refused',
    error: 'topic-forbidden',
    error_description: `the socket's grant does not open ${topic}`,
    topic,
  });
}

function subscribe(gateway: PuniGateway, state: PuniSocketState, topic: PuniTopic): void {
  addSubscription(gateway.subscriptions, state.socket.connection, topic);
  const parts = topicPartsOf(topic).value;
  if (parts?.scope !== 'organization' || parts.stream !== 'presence') return;
  const connections = [...presentConnectionsOf(gateway.presence, parts.organization)];
  state.socket.send({ type: 'presence', topic, connections });
}

/** Where the verifier closes the socket, false: nothing follows. */
async function isStillLive(gateway: PuniGateway, state: PuniSocketState, admission: PuniAdmission) {
  return (
    (await checkLaterFrame(gateway, state, admission, livenessCheckOf(admission))) !== undefined
  );
}

async function answerTopicFrame(
  gateway: PuniGateway,
  state: PuniSocketState,
  admission: PuniAdmission,
  { type, topic }: Extract<PuniLaterFrame, { readonly topic: PuniTopic }>,
): Promise<void> {
  if (type === 'unsubscribe') {
    if (!(await isStillLive(gateway, state, admission))) return;
    removeSubscription(gateway.subscriptions, state.socket.connection, topic);
    state.socket.send({ type: 'unsubscribed', topic });
    return;
  }
  const verdict = await topicVerdictOf(gateway, state, admission, topic);
  if (verdict === 'forbidden') refuseTopic(state, topic);
  if (verdict !== 'allowed') return;
  state.socket.send({ type: 'subscribed', topic });
  subscribe(gateway, state, topic);
}

async function answerLaterFrame(
  gateway: PuniGateway,
  state: PuniSocketState,
  admission: PuniAdmission,
  frame: PuniLaterFrame,
): Promise<void> {
  if ('topic' in frame) {
    await answerTopicFrame(gateway, state, admission, frame);
    return;
  }
  if (frame.type === 'resume') {
    // Checked as itself first, as a resume that names no topic would otherwise reach no verifier.
    if (!(await isStillLive(gateway, state, admission))) return;
    // Nothing is replayed: each topic the grant opens is subscribed and answered resume-too-old,
    // so the client reads its state again.
    const topics = Object.keys(frame.points).flatMap((key) => topicPartsOf(key).value ?? []);
    for (const { topic } of topics) {
      const verdict = await topicVerdictOf(gateway, state, admission, topic);
      if (verdict === 'closed') return;
      if (verdict === 'forbidden') refuseTopic(state, topic);
      if (verdict === 'allowed') {
        subscribe(gateway, state, topic);
        state.socket.send({ type: 'resume-too-old', topic });
      }
    }
    state.socket.send({ type: 'resumed', replayed: {} });
    return;
  }
  if (!(await isStillLive(gateway, state, admission))) return;
  if (frame.type === 'ping') {
    state.socket.send({ type: 'pong' });
    return;
  }
  if (frame.type === 'unread') {
    state.socket.send(invalidFrameRefusalOf(frame.problem));
    return;
  }
  state.socket.send({
    type: 'command-refused',
    id: frame.id,
    error: 'command-unavailable',
    error_description: 'this gateway forwards no command',
  });
}

/**
 * Answers a frame other than auth, each checked anew by the verifier with the token the socket was
 * admitted by, whatever topics it names and whether or not it could be read: a socket whose grant
 * has ended is closed, and a topic its grant does not open is refused while the socket stays.
 */
function answerFrame(
  gateway: PuniGateway,
  connection: string,
  frame: PuniLaterFrame,
): Promise<void> {
  return enqueue(gateway, connection, async (state) => {
    const { admission } = state;
    if (admission !== undefined) {
      await answerLaterFrame(gateway, state, admission, frame);
      return;
    }
    if (frame.type === 'unread') {
      state.socket.send(invalidFrameRefusalOf(frame.problem));
      return;
    }
    state.socket.send({
      type: 'refused',
      error: 'not-authenticated',
      error_description: 'send an auth frame with an access token first',
    });
  });
}

/** Answers a message the socket sent, as `admitSocket` an auth frame and `answerFrame` any other. */
export function answerMessage(gateway: PuniGateway, connection: string, text: string) {
  const { value: frame, problem } = readClientFrame(text);
  if (frame === undefined) return answerFrame(gateway, connection, { type: 'unread', problem });
  return frame.type === 'auth'
    ? admitSocket(gateway, connection, frame)
    : answerFrame(gateway, connection, frame);
}
