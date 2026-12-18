import { describe, expect, test } from 'bun:test';
import type { PuniServerFrame } from '@puni-monorepo/user-platform-contracts';

const organization = 'org_acme';
const grant = 'grant_self_ada';

type PuniFakeOptions = Parameters<typeof import('./admission').createGateway>[0];
type PuniFakeVerification = Awaited<ReturnType<PuniFakeOptions['verifyLaterFrame']>>;
type PuniFakeForwarded = Parameters<PuniFakeOptions['forwardCommand']>;

const live: PuniFakeVerification = {
  principal: { subProfile: 'user', person: 'person_ada', organization },
};

/** A token as auth signs one, unsigned here: the gateway reads its claims before the verifier. */
function tokenOf(): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const exp = Math.floor(Date.now() / 1000) + 300;
  const claims = { sub: 'person_ada', org_id: organization, puni_grant: grant, exp };
  return `${encode({ alg: 'EdDSA' })}.${encode(claims)}.c2lnbmF0dXJl`;
}

/**
 * An admitted socket of a gateway whose later frames the verifier answers with `later`, and whose
 * commands auth answers with `answer`; it keeps what is forwarded and what the socket is sent.
 */
async function openAdmitted(
  later: PuniFakeVerification,
  answer: Awaited<ReturnType<PuniFakeOptions['forwardCommand']>>,
) {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { answerMessage, createGateway, openSocket } = await import('./admission');
  const forwarded: PuniFakeForwarded[] = [];
  const gateway = createGateway({
    verifyAuthFrame: () => Promise.resolve(live),
    verifyLaterFrame: () => Promise.resolve(later),
    recheckSocket: () => Promise.resolve(live),
    windowMilliseconds: 2000,
    readTopic: () => Promise.resolve({ outcome: 'events', events: [] }),
    forwardCommand: (...given) => {
      forwarded.push(given);
      return Promise.resolve(answer);
    },
    ids: { unique: () => crypto.randomUUID() },
    clock: { now: () => new Date() },
    socketAddress: 'https://gw.example.test/socket',
    logFailure: () => undefined,
  });
  const frames: PuniServerFrame[] = [];
  const closed: string[] = [];
  openSocket(gateway, {
    connection: 'tab-1',
    send: (frame) => {
      frames.push(frame);
    },
    close: (name) => {
      closed.push(name);
    },
  });
  const token = tokenOf();
  await answerMessage(gateway, 'tab-1', JSON.stringify({ type: 'auth', token }));
  frames.length = 0;
  const command = {
    type: 'command',
    id: 'c-1',
    command: 'revoke-delegation',
    grant: 'grant_agent',
  } as const;
  const send = () => answerMessage(gateway, 'tab-1', JSON.stringify(command));
  return { token, command, forwarded, frames, closed, send };
}

describe("[p10] a client's command", () => {
  test("is forwarded with the socket's token, in the organization its token names, and answered command-done", async () => {
    const socket = await openAdmitted(live, { outcome: 'done' });
    await socket.send();
    expect(socket.frames).toEqual([{ type: 'command-done', id: 'c-1' }]);
    const [[asked, command] = []] = socket.forwarded;
    expect(asked?.organization).toBe(organization);
    expect(asked?.request.headers.get('authorization')).toBe(`Bearer ${socket.token}`);
    expect(command).toEqual(socket.command);
  });

  test("answers auth's refusal as command-refused, by the name auth gave it", async () => {
    const refusal = { error: 'not-permitted', error_description: 'only an admin revokes it' };
    const socket = await openAdmitted(live, { outcome: 'refused', refusal });
    await socket.send();
    expect(socket.frames).toEqual([{ type: 'command-refused', id: 'c-1', ...refusal }]);
    expect(socket.closed).toEqual([]);
  });

  test('is not forwarded where the verifier finds the grant ended: the socket closes', async () => {
    const ended: PuniFakeVerification = {
      refusal: { reason: 'grant-inactive', detail: 'auth answers the token inactive' },
    };
    const socket = await openAdmitted(ended, { outcome: 'done' });
    await socket.send();
    expect(socket.forwarded).toEqual([]);
    expect(socket.frames).toEqual([]);
    expect(socket.closed).toEqual(['grant-revoked']);
  });
});
