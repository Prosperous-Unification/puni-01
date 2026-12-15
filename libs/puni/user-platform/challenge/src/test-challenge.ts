import type { PuniChallengeVerifier } from '@puni-monorepo/user-platform-ports';

/** Whether `given` is `own`, in a time that depends on their lengths alone. */
function isSameToken(given: string, own: string): boolean {
  let difference = given.length ^ own.length;
  for (let index = 0; index < own.length; index += 1) {
    difference |= (given.charCodeAt(index) || 0) ^ own.charCodeAt(index);
  }
  return difference === 0;
}

/**
 * The challenge of tests and of a host whose owner has chosen no provider yet: it passes its own
 * `token` alone, from any address, and refuses every other by name.
 */
export function createTestChallengeVerifier({
  token,
}: {
  readonly token: string;
}): PuniChallengeVerifier {
  return {
    verify: (given) =>
      Promise.resolve(
        isSameToken(given, token)
          ? { outcome: 'passed' }
          : { outcome: 'refused', reason: 'the challenge token is not the one this host passes' },
      ),
  };
}
