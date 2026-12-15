import { describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import type { PuniPasskeyRegistrationPorts, PuniPluginAnswer } from './passkey-registration';

/** Ports over memory: Ada's sign-ins were last ended with the number 4. */
function openMemory() {
  const steps: string[] = [];
  const note = <T>(step: string, answer: T): Promise<T> => {
    steps.push(step);
    return Promise.resolve(answer);
  };
  const ports: PuniPasskeyRegistrationPorts = {
    transactionRunner: {
      async run(work) {
        steps.push('begin');
        try {
          const value = await work(undefined);
          steps.push('commit');
          return value;
        } catch (cause) {
          steps.push('roll back');
          throw cause;
        }
      },
    },
    locks: { lock: (key) => note(`lock ${key}`, undefined) },
    signInCounter: {
      endedOf: (person) => note(`read ${person}`, person === 'ada' ? 4 : undefined),
    },
  };
  /** The plugin's endpoint, which answers `outcome`. */
  const verifyWith = (outcome: PuniPluginAnswer<string>['outcome']) => () =>
    note('verify registration', { outcome, answer: `${outcome} answer` });
  return { ports, steps, verifyWith };
}

async function register(
  ports: PuniPasskeyRegistrationPorts,
  signInNumber: number | undefined,
  verify: () => Promise<PuniPluginAnswer<string>>,
) {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { registerPasskey } = await import('./passkey-registration');
  return registerPasskey(ports, { person: 'ada', signInNumber }, verify);
}

describe('[p10] a passkey registration', () => {
  test.each([[4], [5]])(
    'that began with the number %p takes the person first, then compares, then calls the plugin',
    async (began) => {
      const { ports, steps, verifyWith } = openMemory();
      expect(await register(ports, began, verifyWith('registered'))).toEqual({
        answer: 'registered answer',
      });
      expect(steps).toEqual([
        'begin',
        'lock person:ada',
        'read ada',
        'verify registration',
        'commit',
      ]);
    },
  );

  test.each([
    ['with a lower number than its person has', 3],
    ['without one', undefined],
  ])('that began %s is refused by name without the plugin', async (_began, signInNumber) => {
    const { ports, steps, verifyWith } = openMemory();
    const answer = await register(ports, signInNumber, verifyWith('registered'));
    expect(answer).toMatchObject({ refusal: { error: 'sign-in-ended' } });
    expect(steps).toEqual(['begin', 'lock person:ada', 'read ada', 'commit']);
  });

  test("that the plugin refuses is answered with the plugin's answer, and all it wrote is rolled back", async () => {
    const { ports, steps, verifyWith } = openMemory();
    expect(await register(ports, 4, verifyWith('refused'))).toEqual({ answer: 'refused answer' });
    expect(steps.at(-1)).toBe('roll back');
  });

  test('where the plugin fails, the failure is rejected as it is', async () => {
    const { ports, steps } = openMemory();
    const failure = new Error('the store went away');
    await rejects(
      register(ports, 4, () => Promise.reject(failure)),
      (cause) => cause === failure,
    );
    expect(steps).toEqual(['begin', 'lock person:ada', 'read ada', 'roll back']);
  });
});
