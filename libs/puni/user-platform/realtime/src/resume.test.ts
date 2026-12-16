import { describe, expect, test } from 'bun:test';
import type {
  PuniFeedRecord,
  PuniServerFrame,
  PuniTopic,
} from '@puni-monorepo/user-platform-contracts';

const topic = 'org:org_acme/members' as PuniTopic;

/** Auth's record of the topic's `sequence`th event. */
function recordOf(sequence: number, about = topic): PuniFeedRecord {
  return {
    topic: about,
    sequence,
    cursor: 100 + sequence,
    at: '2026-12-16T10:00:00.000Z',
    kind: 'membership-changed',
    payload: { person: 'person_bo', role: 'admin' },
  };
}

/** A socket as a resume sees it, which keeps what it is sent and what it subscribes to. */
async function createSocket() {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { createTopicDelivery } = await import('./resume');
  const sent: PuniServerFrame[] = [];
  const subscribed: string[] = [];
  const refused: string[] = [];
  return {
    sent,
    subscribed,
    refused,
    resuming: {
      delivery: createTopicDelivery(),
      socket: {
        send: (frame: PuniServerFrame) => {
          sent.push(frame);
        },
      },
      isClosed: false,
    },
    subscribe: (named: string) => {
      subscribed.push(named);
    },
    refuse: (named: string) => {
      refused.push(named);
    },
  };
}

const sequencesOf = (frames: readonly PuniServerFrame[]) =>
  frames.map((frame) => (frame.type === 'event' ? frame.sequence : frame.type));

describe("[p10] a socket's resume", () => {
  test('replays the events after its point in order, then the live ones held back meanwhile, each once, and names where the topic stands', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { eventFrameOf, handEvent, resumeTopics } = await import('./resume');
    const socket = await createSocket();
    const { delivery } = socket.resuming;
    const send = (frame: PuniServerFrame) => {
      socket.resuming.socket.send(frame);
    };
    const asked: [string, number][] = [];
    const answer = await resumeTopics(
      socket.resuming,
      { [topic]: 2 },
      {
        verdictOf: () => Promise.resolve('allowed'),
        subscribe: socket.subscribe,
        refuse: socket.refuse,
        readTopic: (named, after) => {
          asked.push([named, after]);
          // The gateway's tail brings 4 and 5 while auth's read, which ends at 4, is under way.
          expect(socket.subscribed).toEqual([topic]);
          handEvent(delivery, eventFrameOf(recordOf(4)), send);
          handEvent(delivery, eventFrameOf(recordOf(5)), send);
          return Promise.resolve({ outcome: 'events', events: [recordOf(3), recordOf(4)] });
        },
      },
    );
    expect(answer).toBe('resumed');
    expect(asked).toEqual([[topic, 2]]);
    expect(sequencesOf(socket.sent)).toEqual([3, 4, 5, 'resumed']);
    expect(socket.sent.at(-1)).toEqual({ type: 'resumed', replayed: { [topic]: 5 } });
    expect(socket.sent[0]).not.toHaveProperty('cursor');

    // Live from here on: what it holds is not sent again.
    handEvent(delivery, eventFrameOf(recordOf(5)), send);
    handEvent(delivery, eventFrameOf(recordOf(6)), send);
    expect(sequencesOf(socket.sent)).toEqual([3, 4, 5, 'resumed', 6]);
  });

  test('answers resume-too-old for a point auth pruned past, refuses a topic the grant does not open, and passes over what is no topic', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { resumeTopics } = await import('./resume');
    const socket = await createSocket();
    const foreign = 'org:org_other/members';
    const answer = await resumeTopics(
      socket.resuming,
      { [topic]: 1, [foreign]: 1, 'no-topic': 3 },
      {
        verdictOf: (named) => Promise.resolve(named === foreign ? 'forbidden' : 'allowed'),
        subscribe: socket.subscribe,
        refuse: socket.refuse,
        readTopic: () => Promise.resolve({ outcome: 'resume-too-old' }),
      },
    );
    expect(answer).toBe('resumed');
    expect(socket.refused).toEqual([foreign]);
    expect(socket.subscribed).toEqual([topic]);
    expect(socket.sent).toEqual([
      { type: 'resume-too-old', topic },
      { type: 'resumed', replayed: {} },
    ]);
  });

  test('stops, sending nothing more, where checking a topic or reading it closed the socket', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { resumeTopics } = await import('./resume');
    const checked = await createSocket();
    const steps = {
      subscribe: checked.subscribe,
      refuse: checked.refuse,
      readTopic: () => Promise.resolve({ outcome: 'events', events: [recordOf(2)] } as const),
    };
    const closedByCheck = await resumeTopics(
      checked.resuming,
      { [topic]: 1 },
      { ...steps, verdictOf: () => Promise.resolve('closed') },
    );
    expect(closedByCheck).toBe('closed');
    expect(checked.sent).toEqual([]);

    const read = await createSocket();
    const resuming = { ...read.resuming, isClosed: false };
    const closedByRead = await resumeTopics(
      resuming,
      { [topic]: 1 },
      {
        ...steps,
        verdictOf: () => Promise.resolve('allowed'),
        readTopic: () => {
          resuming.isClosed = true;
          return steps.readTopic();
        },
      },
    );
    expect(closedByRead).toBe('closed');
    expect(read.sent).toEqual([]);
  });
});
