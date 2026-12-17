import { rejects } from 'node:assert/strict';
import { AsyncLocalStorage } from 'node:async_hooks';
import { expect, test } from 'bun:test';
import { readFeedRecord, type PuniFeedRecord } from '@puni-monorepo/user-platform-contracts';
import { postponeLinkPrompt } from '@puni-monorepo/user-platform-identity';
import { describeOnEachDialect } from '@puni-monorepo/user-platform-testing';

async function openFlow(dialect: 'sqlite' | 'postgres') {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openEventFeedFlow } = await import('./event-feed.test-host');
  return openEventFeedFlow(dialect);
}

type Flow = Awaited<ReturnType<typeof openFlow>>;

/** The cursor of the feed's newest event, read past the route. */
async function lastCursorOf(flow: Flow) {
  const read = await flow.eventFeed.allEvents({ cursor: 0 });
  if (read.outcome !== 'events') throw new Error('the feed answered resume-too-old');
  return read.events.at(-1)?.cursor ?? 0;
}

/** The events after `cursor`, as topic, kind and payload, read past the route. */
async function eventsAfter(flow: Flow, cursor: number) {
  const read = await flow.eventFeed.allEvents({ cursor });
  if (read.outcome !== 'events') return read.outcome;
  return read.events.map(({ topic, kind }) => `${topic} ${kind}`);
}

const shown = ({ topic, kind, payload }: PuniFeedRecord) => ({ topic, kind, payload });

/** Moves the organization's rollout to `state`, as a change outside a transaction of its own. */
const moveRollout = (flow: Flow, state: 'available' | 'off') =>
  flow.rolloutPorts.rolloutSettings.save({ organization: flow.organization.id, state });

describeOnEachDialect("auth's event feed", (dialect) => {
  test("[p10] streams from the feed's head at once, naming the cursor it streams after", async () => {
    const flow = await openFlow(dialect);
    await moveRollout(flow, 'available');
    const head = await lastCursorOf(flow);
    // Auth answers at once, though no record has come yet.
    const idle = await flow.readStream('head', 1);
    expect({ status: idle.status, after: idle.after, records: idle.records }).toEqual({
      status: 200,
      after: String(head),
      records: [],
    });
    const stream = await flow.readStream('head', 1, () => moveRollout(flow, 'off'));
    expect(stream.after).toBe(String(head));
    expect(stream.records.map(({ cursor, kind }) => ({ cursor, kind }))).toEqual([
      { cursor: head + 1, kind: 'rollout-changed' },
    ]);
  });

  test('[p10] streams to the gateway, from a cursor, the membership, rollout, linked-state and activity-log events in the order they were committed', async () => {
    const flow = await openFlow(dialect);
    const { organization, members } = flow;
    const admin = await members.addMember('admin');
    const byAdmin = await members.signInAndSelect(admin);
    const from = await lastCursorOf(flow);
    let member = admin;
    const stream = await flow.readStream(from, 6, async () => {
      member = await members.addMember('member');
      await moveRollout(flow, 'available');
      const postponed = await postponeLinkPrompt(flow.rolloutPorts, {
        organization: organization.id,
        person: flow.ada.id,
      });
      if (!('postponedAt' in postponed)) throw new Error('the postponement was refused');
      expect((await members.changeRole(byAdmin, member, 'admin')).status).toBe(200);
    });
    expect({ status: stream.status, type: stream.type }).toEqual({
      status: 200,
      type: 'application/x-ndjson',
    });
    const read: unknown = stream.records.map(shown);
    const at = (stream_: string) => `org:${organization.id}/${stream_}`;
    expect(read).toEqual([
      {
        topic: at('members'),
        kind: 'membership-changed',
        payload: { person: member.id, role: 'member' },
      },
      {
        topic: at('activity-log'),
        kind: 'activity-logged',
        payload: {
          actor: { kind: 'system' },
          action: 'member.join',
          target: `member:${member.id}`,
          summary: 'joined as member',
        },
      },
      { topic: at('rollout'), kind: 'rollout-changed', payload: { state: 'available' } },
      { topic: at('members'), kind: 'linked-state-changed', payload: { person: flow.ada.id } },
      {
        topic: at('members'),
        kind: 'membership-changed',
        payload: { person: member.id, role: 'admin' },
      },
      {
        topic: at('activity-log'),
        kind: 'activity-logged',
        payload: {
          actor: { kind: 'person', id: admin.id },
          action: 'member.role-change',
          target: `member:${member.id}`,
          summary: 'changed a role from member to admin',
        },
      },
    ]);
    expect(stream.records.every((record) => !('problem' in readFeedRecord(record)))).toBe(true);
    const cursors = stream.records.map(({ cursor }) => cursor);
    expect(cursors).toEqual(cursors.toSorted((a, b) => a - b));
    expect(cursors[0]).toBeGreaterThan(from);

    const members_ = stream.records.filter(({ topic }) => topic === at('members'));
    const [first] = members_;
    if (first === undefined) throw new Error('no members event came');
    const resumed = await flow.readTopic(at('members'), first.sequence);
    expect(resumed.status).toBe(200);
    const again: unknown = resumed.body;
    expect(again).toEqual({ events: members_.slice(1) });
  });

  test('[p10] tells no event before its change commits, and none of a change that rolls back', async () => {
    const flow = await openFlow(dialect);
    await flow.openConnections(2);
    const from = await lastCursorOf(flow);
    const outside = AsyncLocalStorage.snapshot();
    const seenBeforeCommit = await flow.transactionRunner.run(async () => {
      await moveRollout(flow, 'available');
      return outside(() => eventsAfter(flow, from));
    });
    expect(seenBeforeCommit).toEqual([]);
    const committed = [`org:${flow.organization.id}/rollout rollout-changed`];
    expect(await eventsAfter(flow, from)).toEqual(committed);

    const failed = flow.transactionRunner.run(async () => {
      await moveRollout(flow, 'off');
      throw new Error('the change fails after its write');
    });
    await rejects(failed, /the change fails after its write/u);
    expect(await eventsAfter(flow, from)).toEqual(committed);
  });

  test('[p10] the daily job prunes the events older than 24 hours and no others, and a resume from before them is too old', async () => {
    const flow = await openFlow(dialect);
    const rollout = `org:${flow.organization.id}/rollout`;
    await moveRollout(flow, 'available');
    const old = await lastCursorOf(flow);
    await Bun.sleep(20);
    const dayStart = new Date();
    await Bun.sleep(20);
    await moveRollout(flow, 'off');
    const kept = await flow.eventFeed.allEvents({ cursor: old });

    flow.moveClockTo(new Date(dayStart.getTime() + 86_400_000));
    await flow.pruneFeedEvents();

    expect(await flow.eventFeed.allEvents({ cursor: old })).toEqual(kept);
    expect(await eventsAfter(flow, old)).toEqual([`${rollout} rollout-changed`]);
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { resumeTooOld } = await import('@puni-monorepo/user-platform-contracts');
    const tooOld = { status: 410, body: resumeTooOld };
    expect(await flow.askStream(String(old - 1))).toEqual(tooOld);
    expect(await flow.readTopic(rollout, 0)).toEqual(tooOld);
    const fromKept: unknown = (await flow.readStream(old, 1)).records.map(shown);
    expect(fromKept).toEqual([
      { topic: rollout, kind: 'rollout-changed', payload: { state: 'off' } },
    ]);
  });

  test('[p20] refuses a reader other than the gateway, one not proved by private_key_jwt, and a malformed request', async () => {
    const flow = await openFlow(dialect);
    const secretClient = await flow.registerClient('client_secret_post');
    const bySecret = {
      client_id: secretClient.client_id,
      client_secret: secretClient.client_secret ?? '',
    };
    expect(await flow.askStream('0', bySecret)).toMatchObject({
      status: 401,
      body: { error: 'invalid_client' },
    });
    const byServer = {
      client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
      client_assertion: await flow.server.assert(flow.streamAddress),
    };
    expect(await flow.askStream('0', byServer)).toMatchObject({
      status: 403,
      body: { error: 'access_denied' },
    });
    expect(await flow.askStream('the start')).toMatchObject({
      status: 400,
      body: { error: 'invalid_request' },
    });
  });
});
