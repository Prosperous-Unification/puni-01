import { describe, expect, test } from 'bun:test';
import type { PuniTestDeliveryFlow } from './delivery.test-host';

/** Long enough for both dialects, each with its own auth process, store and gateways. */
const bothDialectsMs = 240_000;
/** The verifier's cache window, which the backstop asks auth about each socket in. */
const windowMilliseconds = 2000;

type PuniOpenFlow = (dialect: 'sqlite' | 'postgres') => Promise<PuniTestDeliveryFlow>;

/** Runs `work` once for each dialect over a flow of its own, which it closes. */
async function runFlows(work: (flow: PuniTestDeliveryFlow) => Promise<void>): Promise<void> {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const host = await import('./delivery.test-host');
  const openDeliveryFlow: PuniOpenFlow = host.openDeliveryFlow;
  await host.runOnEachDialect(async (dialect) => {
    const flow = await openDeliveryFlow(dialect);
    try {
      await work(flow);
    } finally {
      await flow.close();
    }
  });
}

type PuniGateway = Awaited<ReturnType<PuniTestDeliveryFlow['openGateway']>>;
type PuniSocket = ReturnType<PuniGateway['openSocket']>;

/** A socket of `gateway` admitted by Ada's self token, its nonce frames taken. */
async function openSelfSocket(gateway: PuniGateway, token: string): Promise<PuniSocket> {
  const socket = gateway.openSocket();
  expect(await socket.next()).toMatchObject({ type: 'nonce' });
  socket.send({ type: 'auth', token });
  expect(await socket.next()).toMatchObject({ type: 'authenticated' });
  expect(await socket.next()).toMatchObject({ type: 'nonce' });
  return socket;
}

async function subscribe(socket: PuniSocket, topic: string): Promise<void> {
  socket.send({ type: 'subscribe', topic });
  expect(await socket.next()).toEqual({ type: 'subscribed', topic });
}

/** The sequence of the next frame, which must be an event of `topic`. */
async function nextSequence(socket: PuniSocket, topic: string): Promise<number> {
  const frame = await socket.next();
  expect(frame).toMatchObject({ type: 'event', topic, kind: 'membership-changed' });
  expect(frame).not.toHaveProperty('cursor');
  return Number(frame['sequence']);
}

/** A socket of `gateway` admitted by a delegation's DPoP-bound token and a proof over its nonce. */
async function openDelegationSocket(
  flow: PuniTestDeliveryFlow,
  gateway: PuniGateway,
  delegation: Awaited<ReturnType<PuniTestDeliveryFlow['delegateToDevice']>>,
): Promise<PuniSocket> {
  const socket = gateway.openSocket();
  const first = await socket.next();
  const nonce = String(first['nonce']);
  const dpop = await flow.signSocketProof(delegation.key, delegation.token, nonce);
  socket.send({ type: 'auth', token: delegation.token, dpop });
  expect(await socket.next()).toMatchObject({ type: 'authenticated' });
  expect(await socket.next()).toMatchObject({ type: 'nonce' });
  return socket;
}

describe('[p10] delivery across gateway instances', () => {
  test(
    'two gateways each deliver an event to their subscribers; a reconnect resumes with exactly the missed events in order, and a pruned point gets resume-too-old',
    async () => {
      await runFlows(async (flow) => {
        const token = await flow.issueSelfToken();
        const topic = flow.membersTopic;
        const one = await flow.openGateway({ feed: 'tailed', backstop: 'not-run' });
        const two = await flow.openGateway({ feed: 'tailed', backstop: 'not-run' });
        const onOne = await openSelfSocket(one, token);
        const onTwo = await openSelfSocket(two, token);
        await subscribe(onOne, topic);
        await subscribe(onTwo, topic);

        await flow.changeBoRole('admin');
        const first = await nextSequence(onOne, topic);
        expect(await nextSequence(onTwo, topic)).toBe(first);

        // The first page's socket goes; two changes happen while it is away.
        onOne.close();
        await flow.changeBoRole('member');
        await flow.changeBoRole('admin');
        expect(await nextSequence(onTwo, topic)).toBe(first + 1);
        expect(await nextSequence(onTwo, topic)).toBe(first + 2);

        // It comes back on the other gateway with the point it holds.
        const back = await openSelfSocket(two, token);
        back.send({ type: 'resume', points: { [topic]: first } });
        expect(await nextSequence(back, topic)).toBe(first + 1);
        expect(await nextSequence(back, topic)).toBe(first + 2);
        expect(await back.next()).toEqual({ type: 'resumed', replayed: { [topic]: first + 2 } });
        await flow.changeBoRole('member');
        expect(await nextSequence(back, topic)).toBe(first + 3);
        expect(await nextSequence(onTwo, topic)).toBe(first + 3);

        await flow.pruneFeed();
        const late = await openSelfSocket(one, token);
        late.send({ type: 'resume', points: { [topic]: first } });
        expect(await late.next()).toEqual({ type: 'resume-too-old', topic });
        expect(await late.next()).toEqual({ type: 'resumed', replayed: {} });
        // The gateways read on past the prune.
        await flow.changeBoRole('admin');
        expect(await nextSequence(late, topic)).toBe(first + 4);
      });
    },
    bothDialectsMs,
  );

  test(
    "revoking a delegation closes its socket with grant-revoked by the feed's event, and by the backstop within the window where the event is withheld, ahead of a frame still waiting for auth",
    async () => {
      await runFlows(async (flow) => {
        await flow.issueSelfToken();
        const byEvent = await flow.openGateway({ feed: 'tailed', backstop: 'not-run' });
        const withheld = await flow.openGateway({ feed: 'withheld', backstop: 'run' });
        const told = await flow.delegateToDevice();
        const unseen = await flow.delegateToDevice();
        const toldSocket = await openDelegationSocket(flow, byEvent, told);
        const unseenSocket = await openDelegationSocket(flow, withheld, unseen);
        const other = await openDelegationSocket(flow, byEvent, unseen);

        await flow.revoke(told.grant);
        expect(await toldSocket.closed).toMatchObject({ code: 4010 });

        // A frame of the socket waits for auth's answer, which the gateway gives up on after 2 s.
        flow.holdCommands(5000);
        const arrived = flow.commandArrived();
        unseenSocket.send({
          type: 'command',
          id: 'c-held',
          command: 'revoke-delegation',
          grant: told.grant,
        });
        await arrived;
        await flow.revoke(unseen.grant);
        const revokedAt = performance.now();
        expect(await unseenSocket.closed).toMatchObject({ code: 4010 });
        expect(performance.now() - revokedAt).toBeLessThan(windowMilliseconds);
        // The feed's event closes the same grant's socket on the gateway that reads it.
        expect(await other.closed).toMatchObject({ code: 4010 });
      });
    },
    bothDialectsMs,
  );

  test(
    'a gateway started after the feed was pruned starts at its head and delivers the next event at once',
    async () => {
      await runFlows(async (flow) => {
        const token = await flow.issueSelfToken();
        const topic = flow.membersTopic;
        await flow.changeBoRole('admin');
        await flow.pruneFeed();
        const started = await flow.openGateway({ feed: 'tailed', backstop: 'not-run' });
        const socket = await openSelfSocket(started, token);
        await subscribe(socket, topic);
        await flow.changeBoRole('member');
        const changedAt = performance.now();
        expect(await socket.next()).toMatchObject({
          type: 'event',
          topic,
          payload: { person: flow.bo, role: 'member' },
        });
        expect(performance.now() - changedAt).toBeLessThan(windowMilliseconds);
      });
    },
    bothDialectsMs,
  );
});

describe("[p10] a client's command", () => {
  test(
    "reaches auth's route with the socket's token and is decided as the person it names; an agent's token and a caller that is not the gateway are refused",
    async () => {
      await runFlows(async (flow) => {
        const token = await flow.issueSelfToken();
        const gateway = await flow.openGateway({ feed: 'tailed', backstop: 'not-run' });
        const agent = await flow.delegateToDevice();
        const agentSocket = await openDelegationSocket(flow, gateway, agent);
        const socket = await openSelfSocket(gateway, token);

        agentSocket.send({
          type: 'command',
          id: 'c-1',
          command: 'revoke-delegation',
          grant: agent.grant,
        });
        expect(await agentSocket.next()).toMatchObject({
          type: 'command-refused',
          id: 'c-1',
          error: 'self-grant-required',
        });
        const unproven = await flow.sendCommandAs(agent.client, { token, grant: agent.grant });
        // oauth-provider's client check asks a public client for credentials it cannot have.
        expect(unproven.status).toBe(400);
        expect(await unproven.json()).toMatchObject({ error: 'invalid_client' });
        expect(await flow.grantState(agent.grant)).toBe('active');

        socket.send({
          type: 'command',
          id: 'c-2',
          command: 'revoke-delegation',
          grant: agent.grant,
        });
        expect(await socket.next()).toEqual({ type: 'command-done', id: 'c-2' });
        expect(await flow.grantState(agent.grant)).toBe('revoked');
        expect(await agentSocket.closed).toMatchObject({ code: 4010 });

        const unknown = 'grant_nobody_has';
        socket.send({ type: 'command', id: 'c-3', command: 'revoke-delegation', grant: unknown });
        expect(await socket.next()).toMatchObject({
          type: 'command-refused',
          id: 'c-3',
          error: 'delegation-not-found',
        });
      });
    },
    bothDialectsMs,
  );
});
