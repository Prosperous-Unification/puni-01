import assert from 'node:assert/strict';
import { describe, expect, test } from 'bun:test';
import {
  gateRunOf,
  PuniTestServicesFingerprintMissing,
  PuniTestTargetCommandMissing,
  serviceSetFingerprint,
  testTargetRunOf,
} from './index';

const entrypoint = '/checkout/apps/puni/cli/src/entrypoint.ts';
const words = ['bun', 'test', 'src', '--timeout=20000', '--path-ignore-patterns=**/*.x.test.ts'];
const fingerprint = 'fingerprint of scratch';

describe('[p10] what an Nx test target runs', () => {
  test('with the marker unset or empty, exactly its words in its directory', () => {
    for (const marker of [undefined, '']) {
      expect(
        testTargetRunOf({ directory: 'libs/a', words, marker, fingerprint: undefined, entrypoint }),
      ).toEqual({
        cwd: 'libs/a',
        argv: words,
      });
    }
  });

  test('with the marker set, its words under services run of that target, through the bun on PATH', () => {
    expect(
      testTargetRunOf({ directory: '.', words, marker: 'scratch', fingerprint, entrypoint }),
    ).toEqual({
      cwd: '.',
      argv: [
        'bun',
        entrypoint,
        'dash',
        'ops',
        'services',
        'run',
        '--target',
        'scratch',
        '--',
        ...words,
      ],
    });
  });

  test('without a directory or a command it fails, naming what it was given and the form', () => {
    const cases = [
      { directory: undefined, words: [] },
      { directory: 'libs/a', words: [] },
      { directory: '', words: ['bun'] },
    ];
    const form = 'bun scripts/workspace.ts test-target <directory> <command>';
    for (const given of cases) {
      assert.throws(
        () => testTargetRunOf({ ...given, marker: 'scratch', fingerprint, entrypoint }),
        (thrown: unknown) =>
          thrown instanceof PuniTestTargetCommandMissing && thrown.message.includes(form),
      );
    }
    assert.throws(
      () =>
        testTargetRunOf({
          directory: 'libs/a',
          words: [],
          marker: undefined,
          fingerprint: undefined,
          entrypoint,
        }),
      (thrown: unknown) =>
        thrown instanceof Error && thrown.message.startsWith('test-target was given ["libs/a"]'),
    );
    assert.throws(
      () =>
        testTargetRunOf({
          directory: undefined,
          words: [],
          marker: undefined,
          fingerprint: undefined,
          entrypoint,
        }),
      (thrown: unknown) =>
        thrown instanceof Error && thrown.message.startsWith('test-target was given nothing'),
    );
  });
});

describe('[p10] a set marker reaches no cached target without its fingerprint', () => {
  test('a test target under the marker without the fingerprint fails, naming both and the remedy', () => {
    for (const missing of [undefined, '']) {
      assert.throws(
        () =>
          testTargetRunOf({
            directory: 'libs/a',
            words,
            marker: 'scratch',
            fingerprint: missing,
            entrypoint,
          }),
        (thrown: unknown) =>
          thrown instanceof PuniTestServicesFingerprintMissing &&
          thrown.message.includes('PUNI_TEST_SERVICES_TARGET is scratch') &&
          thrown.message.includes('PUNI_TEST_SERVICES_FINGERPRINT is unset') &&
          thrown.message.includes(
            `puni dash ops services run --target scratch -- ${words.join(' ')}`,
          ),
      );
    }
  });

  test('a gate under the marker without the fingerprint runs itself under services run', () => {
    const parts = ['gate:checks', 'gate:test:shared'];
    expect(gateRunOf({ parts, marker: 'scratch', fingerprint: undefined, entrypoint })).toEqual([
      'bun',
      entrypoint,
      'dash',
      'ops',
      'services',
      'run',
      '--target',
      'scratch',
      '--',
      'bun',
      'scripts/workspace.ts',
      'gate',
      ...parts,
    ]);
    expect(gateRunOf({ parts, marker: 'scratch', fingerprint: '', entrypoint })).toBeDefined();
  });

  test('a gate with the marker unset, or with the fingerprint already set, runs as it is', () => {
    const parts = ['gate:checks'];
    for (const marker of [undefined, '']) {
      expect(gateRunOf({ parts, marker, fingerprint: undefined, entrypoint })).toBeUndefined();
    }
    expect(gateRunOf({ parts, marker: 'scratch', fingerprint, entrypoint })).toBeUndefined();
  });
});

describe('[p20] the fingerprint of a service set', () => {
  const host = { digest: (text: string) => `digest of ${text}` };

  test('digests the target and the pin of each answering service, in a fixed order', () => {
    const pins = { keycloak: 'keycloak@sha256:k', postgres: 'postgres@sha256:p' };
    expect(serviceSetFingerprint(host, { target: 'local', pins })).toBe(
      'digest of {"target":"local","services":[["postgres","postgres@sha256:p"],["keycloak","keycloak@sha256:k"]]}',
    );
    expect(serviceSetFingerprint(host, { target: 'local', pins: { keycloak: 'k' } })).toBe(
      'digest of {"target":"local","services":[["keycloak","k"]]}',
    );
  });
});
