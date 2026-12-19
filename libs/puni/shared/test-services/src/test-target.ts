import type { PuniTestServiceHost } from './contract';
import { PuniTestServicesFingerprintMissing, PuniTestTargetCommandMissing } from './failures';
import { type PuniTestService, testServices } from './services';

/** Where an Nx test target's process starts, and the argv it starts. */
export interface PuniTestTargetRun {
  readonly cwd: string;
  readonly argv: readonly string[];
}

/**
 * What `bun scripts/workspace.ts test-target <directory> <words>` runs, which every Nx `test`,
 * `test-integration` and `test-browser` command is: `words` (the target's command and what Nx
 * appends to it) in `directory`. With `marker`, the value of PUNI_TEST_SERVICES_TARGET, unset or
 * empty, the words run as they are, with no shell and no CLI start; with it set they run under
 * `puni dash ops services run --target <marker>`, started from `entrypoint`, so each target
 * process holds a lease of its own instead of the one it inherited, since Nx runs targets in
 * parallel and their suites empty the same schemas. Both start through the bun on PATH, never
 * this process's own executable, so a bun shim there sees each start. A set marker without
 * `fingerprint`, the value of PUNI_TEST_SERVICES_FINGERPRINT, fails: Nx keyed the target's cache
 * before this task ran, without the services it would use, and a failure is never cached, so no
 * result is reused for another service set under the same marker.
 */
export function testTargetRunOf({
  directory,
  words,
  marker,
  fingerprint,
  entrypoint,
}: {
  readonly directory: string | undefined;
  readonly words: readonly string[];
  readonly marker: string | undefined;
  readonly fingerprint: string | undefined;
  readonly entrypoint: string;
}): PuniTestTargetRun {
  if (directory === undefined || directory === '' || words.length === 0) {
    throw new PuniTestTargetCommandMissing({
      details: { given: [directory ?? '', ...words].filter((word) => word !== '') },
    });
  }
  if (marker === undefined || marker === '') return { cwd: directory, argv: words };
  if (fingerprint === undefined || fingerprint === '')
    throw new PuniTestServicesFingerprintMissing({ details: { marker, command: words.join(' ') } });
  return {
    cwd: directory,
    argv: ['bun', entrypoint, 'dash', 'ops', 'services', 'run', '--target', marker, '--', ...words],
  };
}

/**
 * What `bun scripts/workspace.ts gate <parts>` runs first when PUNI_TEST_SERVICES_TARGET is set
 * and PUNI_TEST_SERVICES_FINGERPRINT is not: the same gate under
 * `puni dash ops services run --target <marker>`, which sets the fingerprint before any part
 * starts Nx, so every cached test target is keyed on the services it uses. Undefined when the
 * gate runs as it is: the marker unset or empty, or the fingerprint already set.
 */
export function gateRunOf({
  parts,
  marker,
  fingerprint,
  entrypoint,
}: {
  readonly parts: readonly string[];
  readonly marker: string | undefined;
  readonly fingerprint: string | undefined;
  readonly entrypoint: string;
}): readonly string[] | undefined {
  if (marker === undefined || marker === '') return undefined;
  if (fingerprint !== undefined && fingerprint !== '') return undefined;
  return [
    'bun',
    entrypoint,
    'dash',
    'ops',
    'services',
    'run',
    '--target',
    marker,
    '--',
    'bun',
    'scripts/workspace.ts',
    'gate',
    ...parts,
  ];
}

/**
 * The value of PUNI_TEST_SERVICES_FINGERPRINT, an input of the cached Nx `test` target: a digest
 * of the target's name and the image pin of each service that answered, and of nothing else, so
 * runs against different service sets never share a cache entry and the value holds no
 * credential, SSH alias or address.
 */
export function serviceSetFingerprint(
  host: Pick<PuniTestServiceHost, 'digest'>,
  {
    target,
    pins,
  }: {
    readonly target: string;
    readonly pins: Readonly<Partial<Record<PuniTestService, string>>>;
  },
): string {
  const services = testServices.flatMap((service) => {
    const pin = pins[service];
    return pin === undefined ? [] : [[service, pin]];
  });
  return host.digest(JSON.stringify({ target, services }));
}
