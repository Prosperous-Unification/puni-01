import { describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import type { PuniFeedEvent, PuniFeedRead } from '@puni-monorepo/user-platform-ports';

const at = new Date('2026-12-16T10:00:00Z');

const joined: PuniFeedEvent = {
  topic: 'org:first/members',
  kind: 'membership-changed',
  payload: { person: 'ada', role: 'member' },
  sequence: 1,
  cursor: 4,
  at,
};
const logged: PuniFeedEvent = {
  topic: 'org:first/activity-log',
  kind: 'activity-logged',
  payload: { actor: { kind: 'system' }, action: 'member.join', target: 'member:ada', summary: 's' },
  sequence: 3,
  cursor: 5,
  at,
};

/** A feed whose every read answers `read`, with the points it was read after. */
function feedOf(read: PuniFeedRead) {
  const asked: unknown[] = [];
  const eventFeed = {
    allEvents: (after: { readonly cursor: number }) => {
      asked.push(after);
      return Promise.resolve(read);
    },
    topicEvents: (topic: string, after: { readonly sequence: number }) => {
      asked.push({ topic, ...after });
      return Promise.resolve(read);
    },
  };
  return { ports: { eventFeed }, asked };
}

describe("[p10] reading auth's event feed", () => {
  test('answers every topic after a cursor, and one topic after a sequence, as feed records', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { feedRecordsAfter, topicRecordsAfter } = await import('./index');
    const { ports, asked } = feedOf({ outcome: 'events', events: [joined, logged] });
    const records = [
      { ...joined, at: at.toISOString() },
      { ...logged, at: at.toISOString() },
    ];
    const afterCursor: unknown = await feedRecordsAfter(ports, { cursor: 3 });
    expect(afterCursor).toEqual({ records });
    const topic = 'org:first/members' as Parameters<typeof topicRecordsAfter>[1]['topic'];
    const afterSequence: unknown = await topicRecordsAfter(ports, { topic, sequence: 0 });
    expect(afterSequence).toEqual({ records });
    expect(asked).toEqual([{ cursor: 3 }, { topic, sequence: 0 }]);
  });

  test("answers the feed's last cursor, where a reader that holds none starts", async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { feedHeadCursor } = await import('./index');
    const eventFeed = { lastCursor: () => Promise.resolve(17) };
    expect(await feedHeadCursor({ eventFeed })).toBe(17);
  });

  test('answers resume-too-old as the feed does', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { feedRecordsAfter } = await import('./index');
    const { ports } = feedOf({ outcome: 'resume-too-old' });
    expect(await feedRecordsAfter(ports, { cursor: 0 })).toEqual({ outcome: 'resume-too-old' });
  });

  test('fails naming the cursor of a stored event that is no feed record', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { feedRecordsAfter } = await import('./index');
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { PuniFeedEventUnreadable } = await import('./failures');
    const misplaced = { ...joined, topic: 'org:first/rollout' };
    const { ports } = feedOf({ outcome: 'events', events: [misplaced] });
    await rejects(feedRecordsAfter(ports, { cursor: 0 }), (cause: unknown) => {
      expect(cause).toBeInstanceOf(PuniFeedEventUnreadable);
      expect(String(cause)).toContain('cursor 4');
      return true;
    });
  });
});

test('[p10] a date the store reads back from a payload is a record again, as its ISO text', async () => {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { feedRecordsAfter } = await import('./index');
  const moved: PuniFeedEvent = {
    topic: 'org:first/rollout',
    kind: 'rollout-changed',
    payload: { state: 'available', graceDate: at },
    sequence: 1,
    cursor: 1,
    at,
  };
  const { ports } = feedOf({ outcome: 'events', events: [moved] });
  const read: unknown = await feedRecordsAfter(ports, { cursor: 0 });
  expect(read).toMatchObject({ records: [{ payload: { graceDate: at.toISOString() } }] });
});
