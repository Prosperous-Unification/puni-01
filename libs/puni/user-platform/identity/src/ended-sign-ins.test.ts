import { describe, expect, test } from 'bun:test';
import type { PuniWrittenWayInPorts } from './ended-sign-ins';

/** Ports over memory: a session of Ada's, whose sign-ins were last ended with the number 4. */
function openMemory() {
  const steps: string[] = [];
  const sessions = new Set(['session-1']);
  const note = <T>(step: string, answer: T): Promise<T> => {
    steps.push(step);
    return Promise.resolve(answer);
  };
  const ports: PuniWrittenWayInPorts = {
    transactionRunner: {
      async run(work) {
        steps.push('begin');
        const value = await work(undefined);
        steps.push('commit');
        return value;
      },
    },
    locks: { lock: (key) => note(`lock ${key}`, undefined) },
    signInCounter: {
      endedOf: (person) => note(`read ${person}`, person === 'ada' ? 4 : undefined),
    },
    waysIn: {
      remove: (kind, ids) => {
        for (const id of ids) sessions.delete(id);
        return note(`remove ${kind} ${ids.join(' ')}`, undefined);
      },
    },
  };
  return { ports, steps, sessions };
}

const readFirst = ['begin', 'lock person:ada', 'read ada'];

async function judge(ports: PuniWrittenWayInPorts, person: string, signInNumber?: number) {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { removeIfEnded } = await import('./ended-sign-ins');
  return removeIfEnded(ports, { person, signInNumber }, { kind: 'sessions', id: 'session-1' });
}

describe('[p10] a session written by a request', () => {
  test.each([[4], [5]])(
    'that began with the number %p, as its person has or higher, stays',
    async (began) => {
      const { ports, steps, sessions } = openMemory();
      expect(await judge(ports, 'ada', began)).toBeUndefined();
      expect([...sessions]).toEqual(['session-1']);
      expect(steps).toEqual([...readFirst, 'commit']);
    },
  );

  test.each([
    ['with a lower number than its person has', 3],
    ['without one', undefined],
  ])('that began %s is removed and refused by name', async (_began, signInNumber) => {
    const { ports, steps, sessions } = openMemory();
    expect((await judge(ports, 'ada', signInNumber))?.error).toBe('sign-in-ended');
    expect([...sessions]).toEqual([]);
    // It is removed in the same transaction, which commits though the request is refused.
    expect(steps).toEqual([...readFirst, 'remove sessions session-1', 'commit']);
  });

  test('of a person who is gone is removed and refused', async () => {
    const { ports, sessions } = openMemory();
    expect((await judge(ports, 'nobody', 9))?.error).toBe('sign-in-ended');
    expect([...sessions]).toEqual([]);
  });
});

describe('[p10] an end of sign-ins', () => {
  test('raises the counter, writes its number, removes and only then drops the link intents', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { endSignIns } = await import('./ended-sign-ins');
    const steps: unknown[] = [];
    const end = (recording: 'recorded' | 'unmatched') =>
      endSignIns(
        {
          signInCounter: {
            raise: () => Promise.resolve(5),
            recordEnd: (asked) => {
              steps.push(asked);
              return Promise.resolve(recording);
            },
          },
          waysIn: {
            removeLinkIntentsOf: (person) => {
              steps.push(`drop intents of ${person}`);
              return Promise.resolve();
            },
          },
        },
        { person: 'ada', among: 'everyone', marksVerified: false },
        () => {
          steps.push('remove');
          return Promise.resolve();
        },
      );
    const recorded = { person: 'ada', signInNumber: 5, among: 'everyone', marksVerified: false };
    expect(await end('recorded')).toBe(5);
    expect(steps).toEqual([recorded, 'remove', 'drop intents of ada']);

    steps.length = 0;
    expect(await end('unmatched')).toBeUndefined();
    expect(steps).toEqual([recorded]);
  });
});
