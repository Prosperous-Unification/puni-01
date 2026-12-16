import { describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';

/** PostgreSQL too where a database the tests may empty is given, as in the gate's postgres part. */
const dialects =
  process.env['PUNI_TEST_POSTGRES_URL'] === undefined
    ? (['sqlite'] as const)
    : (['sqlite', 'postgres'] as const);

const at = new Date('2026-12-16T10:00:00Z');

/** A store with Ada and Bob, an organization `first` and Ada its owner. */
async function openStore(dialect: 'sqlite' | 'postgres') {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openComposedStore } = await import('./composed-store.test-host');
  const store = await openComposedStore(dialect);
  for (const id of ['ada', 'bob']) {
    await store.people.add({ id, name: id, email: `${id}@a.example`, emailVerified: true });
  }
  await store.organizations.add({ id: 'first', name: 'first', slug: 'first' });
  await store.organizations.add({ id: 'second', name: 'second', slug: 'second' });
  /** Each event committed since the last call, as its topic, kind and payload. */
  let cursor = 0;
  const readNew = async () => {
    const read = await store.eventFeed.allEvents({ cursor });
    if (read.outcome !== 'events') throw new Error('the feed answered resume-too-old');
    cursor = read.events.at(-1)?.cursor ?? cursor;
    // SQLite's adapter reads a date in the payload back as a Date, which JSON writes as written.
    const payloadOf = (payload: unknown): unknown => JSON.parse(JSON.stringify(payload));
    return read.events.map(({ topic, kind, payload }) => ({
      topic,
      kind,
      payload: payloadOf(payload),
    }));
  };
  return { ...store, readNew };
}

const joined = (organization: string, person: string, role: string | null) => ({
  topic: `org:${organization}/members`,
  kind: 'membership-changed',
  payload: { person, role },
});

describe.each(dialects)("[p10] the events of a change's transaction: %s", (dialect) => {
  test('are appended at its end, after every lock it takes, and only once it commits', async () => {
    const { memberships, locks, transactionRunner, eventFeed, readNew } = await openStore(dialect);
    const seenInside = await transactionRunner.run(async () => {
      await memberships.add({ organization: 'first', person: 'ada', role: 'owner' });
      await locks.lock('person:ada');
      return eventFeed.allEvents({ cursor: 0 });
    });
    expect(seenInside).toEqual({ outcome: 'events', events: [] });
    expect(await readNew()).toEqual([joined('first', 'ada', 'owner')]);
  });

  test('are dropped with a nested run that rolls back, and with the transaction', async () => {
    const { memberships, transactionRunner, readNew } = await openStore(dialect);
    await transactionRunner.run(async () => {
      await memberships.add({ organization: 'first', person: 'ada', role: 'owner' });
      const nested = transactionRunner.run(async () => {
        await memberships.add({ organization: 'first', person: 'bob', role: 'member' });
        throw new Error('the nested run fails');
      });
      await rejects(nested, /nested run fails/u);
    });
    expect(await readNew()).toEqual([joined('first', 'ada', 'owner')]);
    const failing = transactionRunner.run(async () => {
      await memberships.add({ organization: 'second', person: 'bob', role: 'member' });
      throw new Error('the transaction fails');
    });
    await rejects(failing, /transaction fails/u);
    expect(await readNew()).toEqual([]);
  });

  test('tell each repository change on its topic; a write outside one is told in its own', async () => {
    const store = await openStore(dialect);
    const { memberships, organizations, rolloutSettings, transactionRunner, readNew } = store;
    await memberships.add({ organization: 'first', person: 'ada', role: 'owner' });
    await transactionRunner.run(async () => {
      await memberships.add({ organization: 'first', person: 'bob', role: 'member' });
      await memberships.replace({ organization: 'first', person: 'bob', role: 'admin' });
      await organizations.addActivity({
        organization: 'first',
        actor: { kind: 'person', id: 'ada' },
        session: 'session-1',
        action: 'member.role-change',
        target: 'member:bob',
        summary: 'changed a role from member to admin',
        at,
      });
      await rolloutSettings.save({ organization: 'first', state: 'available', graceDate: at });
      await memberships.remove({ organization: 'first', person: 'bob' });
    });
    await transactionRunner.run(() => organizations.remove('first'));
    expect(await readNew()).toEqual([
      joined('first', 'ada', 'owner'),
      joined('first', 'bob', 'member'),
      joined('first', 'bob', 'admin'),
      {
        topic: 'org:first/activity-log',
        kind: 'activity-logged',
        payload: {
          actor: { kind: 'person', id: 'ada' },
          action: 'member.role-change',
          target: 'member:bob',
          summary: 'changed a role from member to admin',
        },
      },
      {
        topic: 'org:first/rollout',
        kind: 'rollout-changed',
        payload: { state: 'available', graceDate: at.toISOString() },
      },
      joined('first', 'bob', null),
      joined('first', 'ada', null),
    ]);
  });
});

// SQLite runs one transaction after another, so two that wait for each other cannot meet there.
const postgres = dialects.filter((dialect) => dialect === 'postgres');

describe.each(postgres)('[p10] two changes at once: %s', (dialect) => {
  test('do not deadlock where one takes a lock after a write that tells an event', async () => {
    const { memberships, locks, transactionRunner, openConnections, readNew } =
      await openStore(dialect);
    await openConnections(2);
    const told = Promise.withResolvers<undefined>();
    const held = Promise.withResolvers<undefined>();
    const first = transactionRunner.run(async () => {
      await memberships.add({ organization: 'first', person: 'ada', role: 'owner' });
      told.resolve(undefined);
      await held.promise;
      await locks.lock('person:bob');
    });
    const second = transactionRunner.run(async () => {
      await locks.lock('person:bob');
      held.resolve(undefined);
      await told.promise;
      await memberships.add({ organization: 'second', person: 'bob', role: 'owner' });
    });
    await Promise.all([first, second]);
    expect(await readNew()).toEqual([
      joined('second', 'bob', 'owner'),
      joined('first', 'ada', 'owner'),
    ]);
  });
});
