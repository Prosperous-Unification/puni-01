import { describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';

/** PostgreSQL too where a database the tests may empty is given, as in the gate's postgres part. */
const reachedDialects =
  process.env['PUNI_TEST_POSTGRES_URL'] === undefined
    ? (['sqlite'] as const)
    : (['sqlite', 'postgres'] as const);

type Row = Readonly<Record<string, unknown>>;

interface Constraint {
  readonly table: string;
  readonly row: Row;
  /** What the refused second row has in place of `row`'s, so that no other constraint refuses it. */
  readonly refused?: Row;
  /** Each is accepted beside `row` with these values in place of its own. */
  readonly accepted: Readonly<Record<string, Row>>;
}

const at = new Date('2026-12-14T06:00:00Z');
const later = new Date('2026-12-14T07:00:00Z');

const selfGrant = {
  kind: 'self',
  organization: 'first',
  person: 'ada',
  session: 'session-1',
  scopes: [],
  targets: ['org:first'],
  audience: 'https://auth.example',
  depth: 0,
  asThemself: false,
  version: 1,
  expiresAt: later,
  idleUntil: later,
  state: 'active',
  createdAt: at,
};
const agent = { name: 'Helper', organization: 'first' };
const feedEvent = { topic: 'org:first', sequence: 1, cursor: 1, kind: 'joined', payload: {}, at };

const constraints: Readonly<Record<string, Constraint>> = {
  'one membership of a person in an organization': {
    table: 'member',
    row: { organizationId: 'first', userId: 'ada', role: 'member', createdAt: at },
    accepted: {
      'of another person': { userId: 'bob' },
      'in another organization': { organizationId: 'second' },
    },
  },
  'one account of an account id at a provider': {
    table: 'account',
    row: { providerId: 'github', accountId: '7', userId: 'ada', createdAt: at, updatedAt: at },
    accepted: {
      'at another provider': { providerId: 'google' },
      'of another account id': { accountId: '8' },
    },
  },
  'one active self grant of a session in an organization': {
    table: 'grant',
    row: selfGrant,
    accepted: {
      'in another organization': { organization: 'second' },
      'of another session': { session: 'session-2' },
      'that is revoked': { state: 'revoked' },
      'that is a delegation': { kind: 'delegation' },
    },
  },
  'one verified claim of a domain': {
    table: 'organization_domain',
    row: { organization: 'first', domain: 'a.example', challenge: 'c', state: 'verified' },
    refused: { organization: 'second' },
    accepted: {
      'of another domain': { organization: 'second', domain: 'b.example' },
      'that is pending': { organization: 'second', state: 'pending' },
      'that is lapsed': { organization: 'second', state: 'lapsed' },
    },
  },
  'one implicit agent of a person and client in an organization': {
    table: 'agent',
    row: { ...agent, implicitPerson: 'ada', implicitClient: 'editor' },
    accepted: {
      'of another person': { implicitPerson: 'bob' },
      'of another client': { implicitClient: 'shell' },
      'in another organization': { organization: 'second' },
      'that is not implicit': { implicitPerson: undefined, implicitClient: undefined },
    },
  },
  'one open request of a person to join an organization': {
    table: 'join_request',
    row: { organization: 'first', person: 'ada', state: 'open' },
    accepted: {
      'of another person': { person: 'bob' },
      'to join another organization': { organization: 'second' },
      'that was approved': { state: 'approved' },
      'that was refused': { state: 'refused' },
    },
  },
  'one event of a sequence in a topic': {
    table: 'event',
    row: feedEvent,
    refused: { cursor: 2 },
    accepted: {
      'in another topic': { topic: 'org:second', cursor: 2 },
      'of the next sequence': { sequence: 2, cursor: 2 },
    },
  },
  'one use of a DPoP proof of a key': {
    table: 'dpop_proof',
    row: { keyThumbprint: 'key-1', proofId: 'proof-1', expiresAt: later },
    accepted: {
      'of another key': { keyThumbprint: 'key-2' },
      'of another proof': { proofId: 'proof-2' },
    },
  },
  'one claim of a domain by an organization': {
    table: 'organization_domain',
    row: { organization: 'first', domain: 'a.example', challenge: 'c', state: 'pending' },
    accepted: {
      'of another domain': { domain: 'b.example' },
      'by another organization': { organization: 'second' },
    },
  },
  'one join policy of a domain in an organization': {
    table: 'join_policy',
    row: { organization: 'first', domain: 'a.example', mode: 'invite-only' },
    accepted: {
      'of another domain': { domain: 'b.example' },
      'in another organization': { organization: 'second' },
    },
  },
  'one link prompt of a person in an organization': {
    table: 'link_prompt',
    row: { organization: 'first', person: 'ada', postponedAt: at },
    accepted: {
      'of another person': { person: 'bob' },
      'in another organization': { organization: 'second' },
    },
  },
  'one rollout of an organization': {
    table: 'rollout',
    row: { organization: 'first', state: 'off' },
    accepted: { 'of another organization': { organization: 'second' } },
  },
  'one session policy of an organization': {
    table: 'session_policy',
    row: { organization: 'first', lifetimeSeconds: 604_800, idleTimeoutSeconds: 86_400 },
    accepted: { 'of another organization': { organization: 'second' } },
  },
  'one row of a certificate of a connection': {
    table: 'idp_certificate',
    row: { connection: 'connection-1', fingerprint: 'f1', notAfter: later },
    accepted: {
      'of another connection': { connection: 'connection-2' },
      'of another certificate': { fingerprint: 'f2' },
    },
  },
  'one count of a key in a window': {
    table: 'rate_counter',
    row: { keyHash: 'h1', windowStart: at, count: 1 },
    accepted: {
      'of another key': { keyHash: 'h2' },
      'in another window': { windowStart: later },
    },
  },
  'one refresh token of a hash': {
    table: 'refresh_token',
    row: { family: 'family-1', hash: 'h1', expiresAt: later },
    accepted: { 'of another hash': { hash: 'h2' } },
  },
  'one extension of a device code': {
    table: 'device_extension',
    row: { deviceCode: 'code-1', scopes: [], targets: [], lifetimeSeconds: 60 },
    accepted: { 'of another device code': { deviceCode: 'code-2' } },
  },
  'one feed state of a topic': {
    table: 'feed_topic',
    row: { topic: 'org:first', lastSequence: 1 },
    accepted: { 'of another topic': { topic: 'org:second' } },
  },
};

/** Drizzle names the statement that failed, and the database's reason as its cause. */
function failsAsDuplicate({ cause }: Error): boolean {
  return cause instanceof Error && /unique constraint/iu.test(cause.message);
}

describe.each(reachedDialects)('[p10] a database made from the generated tables: %s', (dialect) => {
  async function openRows() {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { openTestRows } = await import('./stores.test-host');
    const rows = await openTestRows(dialect);
    for (const id of ['ada', 'bob']) {
      const email = `${id}@people.example`;
      await rows.add('user', { id, name: id, email, createdAt: at, updatedAt: at });
    }
    for (const id of ['first', 'second']) {
      await rows.add('organization', { id, name: id, slug: id, createdAt: at });
    }
    return rows;
  }

  test.each(Object.entries(constraints))(
    'keeps %s: it refuses a second and accepts a row that differs',
    async (_name, { table, row, refused, accepted }) => {
      for (const [which, changes] of Object.entries(accepted)) {
        const { add } = await openRows();
        await add(table, row);
        await rejects(add(table, { ...row, ...refused }), failsAsDuplicate);
        expect(await add(table, { ...row, ...changes }), which).toBeTruthy();
      }
    },
  );

  test('refuses a second event of one cursor, whatever its topic', async () => {
    const { add } = await openRows();
    await add('event', feedEvent);
    await rejects(add('event', { ...feedEvent, topic: 'org:second' }), failsAsDuplicate);
  });

  test('frees a verified domain when the organization that holds it is deleted', async () => {
    const { add, remove } = await openRows();
    const claim = { domain: 'a.example', challenge: 'c', state: 'verified' };
    await add('organization_domain', { ...claim, organization: 'first' });
    await remove('organization', 'first');
    expect(await add('organization_domain', { ...claim, organization: 'second' })).toMatchObject(
      claim,
    );
  });
});
