import { describe, expect, test } from 'bun:test';
import type { PuniProofRun, PuniProofTest } from './proof';

const file = { path: 'libs/a/src/a.test.ts', content: "test('a holds', () => {});" };

function testThat(outcome?: PuniProofRun['outcome']): PuniProofTest {
  return {
    name: 'libs/a/src/a.test.ts > a holds',
    files: [file],
    expect: 'Expected: 1',
    ...(outcome === undefined ? {} : { run: { commit: 'abc123', outcome, why: outcome } }),
  };
}

/** Loaded in each test's body, so that on a base without proof.ts the test fails rather than its file. */
const proofModule = () =>
  // eslint-disable-next-line no-restricted-syntax -- a static import of proof.ts would break this file on a base without it, so its named tests could prove nothing there
  import('./proof');

describe('[p20] the proof a point carries', () => {
  test('a bug is proven when any test failed as claimed', async () => {
    const { proofStanding } = await proofModule();
    expect(proofStanding({ proof: { tests: [testThat('failed-as-claimed')] } })).toBe('proven');
    expect(
      proofStanding({
        proof: { tests: [testThat('passed'), testThat('broken'), testThat('failed-as-claimed')] },
      }),
    ).toBe('proven');
    expect(proofStanding({ proof: { tests: [testThat('failed-otherwise')] } })).toBe('unproven');
    expect(proofStanding({})).toBe('none');
  });

  test('a bug is refuted only when every test passed', async () => {
    const { proofStanding } = await proofModule();
    expect(proofStanding({ proof: { tests: [testThat('passed'), testThat('passed')] } })).toBe(
      'refuted',
    );
    expect(proofStanding({ proof: { tests: [testThat('passed'), testThat('broken')] } })).toBe(
      'unproven',
    );
    expect(proofStanding({ proof: { tests: [testThat('passed'), testThat()] } })).toBe('unproven');
    expect(
      proofStanding({ proof: { unprovable: [{ reason: 'documentation', why: 'A wiki page.' }] } }),
    ).toBe('unproven');
  });

  test('a proof holds tests or unprovable reasons, never both and never neither', async () => {
    const { pointProofSchema } = await proofModule();
    const reason = { reason: 'infrastructure', why: 'Only a test machine shows it.' };
    const allowed = (value: unknown) => pointProofSchema.allows(value);
    expect([{ tests: [testThat()] }, { unprovable: [reason] }].map(allowed)).toEqual([true, true]);
    expect(
      [
        { tests: [testThat()], unprovable: [reason] },
        {},
        { tests: [] },
        { unprovable: [] },
        { tests: [{ ...testThat(), files: [] }] },
        { tests: [{ ...testThat(), expect: ' ' }] },
        { unprovable: [{ ...reason, reason: 'configuration' }] },
      ].map(allowed),
    ).toEqual([false, false, false, false, false, false, false]);
  });
});
