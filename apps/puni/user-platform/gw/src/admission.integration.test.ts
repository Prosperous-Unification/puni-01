import { describe, expect, test } from 'bun:test';

async function openStandIn() {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const host = await import('./admission.test-host');
  const auth = await host.openAuthStandIn();
  const gateway = await host.openGateway(auth);
  const { activeBody, createProofKey, organization, signSocketProof } = host;
  return { host: { activeBody, createProofKey, organization, signSocketProof }, auth, gateway };
}

type Flow = Awaited<ReturnType<typeof openStandIn>>;

/** A socket admitted by `token`, its nonce and its `authenticated` frame taken. */
async function openAdmitted({ gateway }: Flow, token: string) {
  const socket = gateway.openSocket();
  expect(await socket.next()).toMatchObject({ type: 'nonce' });
  socket.send({ type: 'auth', token });
  expect(await socket.next()).toMatchObject({ type: 'authenticated' });
  expect(await socket.next()).toMatchObject({ type: 'nonce' });
  return socket;
}

/** A DPoP-bound token of the notes agent, acting for Ada, which opens no topic's permission. */
async function issueAgentToken({ host, auth }: Flow) {
  const key = await host.createProofKey();
  const grant = 'grant_agent';
  const token = await auth.signToken({
    sub: 'agent_notes',
    sub_profile: 'ai_agent',
    puni_grant: grant,
    cnf: { jkt: key.thumbprint },
    act: { sub: 'person_ada' },
  });
  const body = host.activeBody({
    sub: 'agent_notes',
    subProfile: 'ai_agent',
    grant,
    person: 'person_ada',
    permissions: ['mcp-tool.read'],
    targets: [`org:${host.organization}/mcp:notes`],
  });
  auth.answer(token, body);
  return { key, token };
}

const cacheWindowMilliseconds = 2000;

describe("[p10] the gateway's admission", () => {
  test('refuses at the upgrade an origin other than the fe’s, none, and a token in the URL', async () => {
    const { auth, gateway } = await openStandIn();
    const foreign = await gateway.askUpgrade('/socket', 'https://elsewhere.example.test');
    expect(foreign.status).toBe(403);
    expect(await foreign.json()).toMatchObject({ error: 'origin-refused' });
    expect((await gateway.askUpgrade('/socket', undefined)).status).toBe(403);
    const inUrl = await gateway.askUpgrade('/socket?access_token=abc', auth.issuer);
    expect(inUrl.status).toBe(400);
    expect(await inUrl.json()).toMatchObject({ error: 'token-in-url' });

    expect(await gateway.openSocket('https://elsewhere.example.test').opened).toBe('refused');
    const token = await auth.issueSelfToken('person_ada', 'grant_self_ada');
    const query = `?access_token=${token}`;
    expect(await gateway.openSocket(auth.issuer, { query }).opened).toBe('refused');
    expect(await gateway.openSocket().opened).toBe('opened');
    expect(auth.introspected).toEqual([]);
  });

  test('refuses an upgrade at any other path the router gives the socket’s route, before any check could be skipped', async () => {
    const { auth, gateway } = await openStandIn();
    const foreign = 'https://elsewhere.example.test';
    const variants = ['/socket/', '/socket/.', '/socket/%2E', 'http://127.0.0.1/socket/'];
    for (const target of variants) {
      expect(await gateway.askRawUpgrade(target, foreign)).toMatch(/^HTTP\/1\.1 40[34] /u);
      expect(await gateway.askRawUpgrade(target, auth.issuer)).toMatch(/^HTTP\/1\.1 404 /u);
      const withToken = `${target}?access_token=abc`;
      expect(await gateway.askRawUpgrade(withToken, auth.issuer)).toMatch(/^HTTP\/1\.1 4\d\d /u);
    }
    // The router reads the path by the Host header's length; any it then finds is refused too.
    for (const host of ['x', 'a-much-longer-host-than-the-gateway-listens-on.example.test']) {
      for (const target of ['/socket', '/socket/', '/xsocket', '/socket?access_token=abc']) {
        const answer = await gateway.askRawUpgrade(target, foreign, { host });
        expect(answer).toMatch(/^HTTP\/1\.1 40[034] /u);
      }
    }

    const askedAtSlash = await gateway.askUpgrade('/socket/', foreign);
    expect(askedAtSlash.status).toBe(404);
    expect(await askedAtSlash.json()).toMatchObject({ error: 'not-found' });
    expect(await gateway.openSocketAt('/socket/', foreign).opened).toBe('refused');
    expect(await gateway.openSocketAt('/socket/', auth.issuer).opened).toBe('refused');
    const token = await auth.issueSelfToken('person_ada', 'grant_self_ada');
    const query = `/socket/?access_token=${token}`;
    expect(await gateway.openSocketAt(query, auth.issuer).opened).toBe('refused');
    expect(auth.introspected).toEqual([]);
  });

  test('closes a socket that sends no auth frame by the deadline, and answers no frame before one', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const host = await import('./admission.test-host');
    const auth = await host.openAuthStandIn();
    const gateway = await host.openGateway(auth, { authDeadlineMilliseconds: 300 });
    const socket = gateway.openSocket();
    expect(await socket.next()).toMatchObject({ type: 'nonce' });
    socket.send({ type: 'subscribe', topic: `person:person_ada/sessions` });
    expect(await socket.next()).toMatchObject({ type: 'refused', error: 'not-authenticated' });
    expect(await socket.closed).toMatchObject({ code: 4001 });
  });

  test('admits a self token sent in the auth frame, and takes a new one of the same grant', async () => {
    const flow = await openStandIn();
    const { auth } = flow;
    const first = await auth.issueSelfToken('person_ada', 'grant_self_ada');
    const socket = await openAdmitted(flow, first);
    expect(auth.introspected).toEqual([first]);

    const renewed = await auth.issueSelfToken('person_ada', 'grant_self_ada');
    socket.send({ type: 'auth', token: renewed });
    expect(await socket.next()).toMatchObject({ type: 'authenticated' });
    expect(await socket.next()).toMatchObject({ type: 'nonce' });

    const other = await auth.issueSelfToken('person_ada', 'grant_self_other');
    socket.send({ type: 'auth', token: other });
    expect(await socket.closed).toMatchObject({ code: 4003 });
  });

  test('refuses a token that is not auth’s, not live, or for another audience', async () => {
    const flow = await openStandIn();
    const { auth, gateway } = flow;
    const refusalOf = async (token: string) => {
      const socket = gateway.openSocket();
      await socket.next();
      socket.send({ type: 'auth', token });
      return (await socket.closed).code;
    };
    expect(await refusalOf('not-a-token')).toBe(4003);
    const revoked = await auth.signToken({
      sub: 'person_ada',
      sub_profile: 'user',
      puni_grant: 'grant_self_ada',
    });
    expect(await refusalOf(revoked)).toBe(4010);
    const elsewhere = await auth.signToken({
      sub: 'person_ada',
      sub_profile: 'user',
      puni_grant: 'grant_self_ada',
      aud: 'https://notes.example.test/mcp',
    });
    auth.answer(elsewhere, flow.host.activeBody({ sub: 'person_ada', grant: 'grant_self_ada' }));
    expect(await refusalOf(elsewhere)).toBe(4003);
  });

  test('admits an agent token by a DPoP proof over the gateway’s nonce, and refuses a foreign proof or none', async () => {
    const flow = await openStandIn();
    const { host, gateway } = flow;
    const { key, token } = await issueAgentToken(flow);
    const refusalBy = async (proofOf: (nonce: string) => Promise<string | undefined>) => {
      const socket = gateway.openSocket();
      const nonce = await socket.nextNonce();
      const dpop = await proofOf(nonce);
      socket.send({ type: 'auth', token, ...(dpop === undefined ? {} : { dpop }) });
      return socket.closed;
    };
    const foreignKey = await host.createProofKey();
    const foreign = await refusalBy((nonce) => host.signSocketProof(foreignKey, token, nonce));
    expect(foreign).toMatchObject({ code: 4003 });
    expect(foreign.reason).toContain('another key');
    const staleNonce = await refusalBy(() => host.signSocketProof(key, token, 'an-older-nonce'));
    expect(staleNonce).toMatchObject({ code: 4003 });
    expect(staleNonce.reason).toContain('nonce');
    expect(await refusalBy(() => Promise.resolve(undefined))).toMatchObject({ code: 4003 });

    const socket = gateway.openSocket();
    const nonce = await socket.nextNonce();
    socket.send({ type: 'auth', token, dpop: await host.signSocketProof(key, token, nonce) });
    expect(await socket.next()).toMatchObject({ type: 'authenticated' });
    const next = (await socket.next()) as { readonly type: string; readonly nonce: string };
    expect(next.type).toBe('nonce');
    expect(next.nonce).not.toBe(nonce);
    socket.send({ type: 'ping' });
    expect(await socket.next()).toEqual({ type: 'pong' });
  });

  test('verifies every frame of every kind: once auth answers the grant ended, the next frame closes the socket', async () => {
    const flow = await openStandIn();
    const { auth, host } = flow;
    const token = await auth.issueSelfToken('person_ada', 'grant_self_ada');
    const socket = await openAdmitted(flow, token);
    socket.send({ type: 'ping' });
    expect(await socket.next()).toEqual({ type: 'pong' });
    socket.sendText('{not a frame');
    expect(await socket.next()).toMatchObject({ type: 'refused', error: 'invalid-frame' });
    socket.send({ type: 'teleport' });
    expect(await socket.next()).toMatchObject({ type: 'refused', error: 'invalid-frame' });

    const members = `org:${host.organization}/members`;
    const laterFrames = {
      ping: { type: 'ping' },
      subscribe: { type: 'subscribe', topic: members },
      'subscribe to presence': { type: 'subscribe', topic: `org:${host.organization}/presence` },
      'subscribe to a person topic': { type: 'subscribe', topic: 'person:person_ada/sessions' },
      unsubscribe: { type: 'unsubscribe', topic: members },
      'resume naming no topic': { type: 'resume', points: {} },
      'resume naming a topic': { type: 'resume', points: { [members]: 3 } },
      command: {
        type: 'command',
        id: 'command-1',
        command: 'revoke-delegation',
        grant: 'grant_agent',
      },
      'frame of no kind': { type: 'teleport' },
      'text that is no frame': '{not a frame',
      'auth frame renewing the token': 'renew',
    } as const;
    const sockets = [];
    for (const [kind, frame] of Object.entries(laterFrames)) {
      const kindToken = await auth.issueSelfToken('person_ada', 'grant_self_ada');
      sockets.push({ kind, frame, token: kindToken, socket: await openAdmitted(flow, kindToken) });
    }
    auth.answer(token, undefined);
    for (const { token: kindToken } of sockets) auth.answer(kindToken, undefined);
    await Bun.sleep(cacheWindowMilliseconds + 100);

    socket.send({ type: 'ping' });
    expect(await socket.closed).toMatchObject({ code: 4010 });
    expect(auth.introspected.filter((each) => each === token)).toEqual([token, token]);
    const answers: Record<string, unknown> = {};
    const reintrospected: Record<string, number> = {};
    for (const { kind, frame, token: kindToken, socket: kindSocket } of sockets) {
      if (frame === 'renew') kindSocket.send({ type: 'auth', token: kindToken });
      else if (typeof frame === 'string') kindSocket.sendText(frame);
      else kindSocket.send(frame);
      const answer = await Promise.race([kindSocket.closed, kindSocket.next()]);
      answers[kind] = 'code' in answer ? answer.code : answer;
      reintrospected[kind] = auth.introspected.filter((each) => each === kindToken).length;
    }
    const kinds = Object.keys(laterFrames);
    expect(answers).toEqual(Object.fromEntries(kinds.map((kind) => [kind, 4010])));
    expect(reintrospected).toEqual(Object.fromEntries(kinds.map((kind) => [kind, 2])));
  });

  test('refuses a subscription to a topic the catalogue does not open, and keeps the socket', async () => {
    const flow = await openStandIn();
    const { auth, host } = flow;
    const token = await auth.issueSelfToken('person_ada', 'grant_self_ada');
    const socket = await openAdmitted(flow, token);
    const answerTo = async (topic: string) => {
      socket.send({ type: 'subscribe', topic });
      return socket.next();
    };
    const allowed = [`org:${host.organization}/members`, 'person:person_ada/sessions'];
    for (const topic of allowed)
      expect(await answerTo(topic)).toEqual({ type: 'subscribed', topic });
    const forbidden = [
      `org:${host.organization}/activity-log`,
      'org:org_beta/members',
      'person:person_bo/sessions',
    ];
    for (const topic of forbidden) {
      expect(await answerTo(topic)).toMatchObject({
        type: 'refused',
        error: 'topic-forbidden',
        topic,
      });
    }
    expect(await answerTo('org:org_acme/secrets')).toMatchObject({ error: 'invalid-frame' });
    socket.send({ type: 'unsubscribe', topic: allowed[0] ?? '' });
    expect(await socket.next()).toEqual({ type: 'unsubscribed', topic: allowed[0] });

    const agent = await issueAgentToken(flow);
    const agentSocket = flow.gateway.openSocket();
    const nonce = await agentSocket.nextNonce();
    const dpop = await host.signSocketProof(agent.key, agent.token, nonce);
    agentSocket.send({ type: 'auth', token: agent.token, dpop });
    await agentSocket.next();
    await agentSocket.next();
    for (const topic of [`org:${host.organization}/members`, 'person:person_ada/delegations']) {
      agentSocket.send({ type: 'subscribe', topic });
      expect(await agentSocket.next()).toMatchObject({ error: 'topic-forbidden', topic });
    }
  });

  test('counts presence by connection: two tabs of one person are two, and one after a tab closes', async () => {
    const flow = await openStandIn();
    const { auth, host } = flow;
    const topic = `org:${host.organization}/presence`;
    const adminToken = await auth.issueSelfToken('person_root', 'grant_self_root');
    const admin = await openAdmitted(flow, adminToken);
    admin.send({ type: 'subscribe', topic });
    expect(await admin.next()).toEqual({ type: 'subscribed', topic });
    const people = async () => {
      const frame = (await admin.next()) as {
        readonly type: string;
        readonly connections: readonly { readonly person: string }[];
      };
      expect(frame.type).toBe('presence');
      return frame.connections.map(({ person }) => person).sort();
    };
    expect(await people()).toEqual(['person_root']);

    const first = await openAdmitted(flow, await auth.issueSelfToken('person_ada', 'grant_tab_1'));
    expect(await people()).toEqual(['person_ada', 'person_root']);
    await openAdmitted(flow, await auth.issueSelfToken('person_ada', 'grant_tab_2'));
    expect(await people()).toEqual(['person_ada', 'person_ada', 'person_root']);

    first.close();
    expect(await people()).toEqual(['person_ada', 'person_root']);
  });
});

describe('[p20] the gateway as a service', () => {
  test("answers /health while it runs, and /ready while auth's key set answers", async () => {
    const { auth, gateway } = await openStandIn();
    const ask = (path: string) => gateway.http.handle(new Request(`http://127.0.0.1${path}`));
    expect((await ask('/health')).status).toBe(200);
    expect((await ask('/ready')).status).toBe(200);
    await auth.stop();
    const notReady = await ask('/ready');
    expect(notReady.status).toBe(503);
    expect(await notReady.json()).toMatchObject({ error: 'not-ready' });
  });
});
