import { isSyntaxError, type PuniValueOrProblem } from '@puni-monorepo/shared-failures';
import { type } from 'arktype';

const commit = type(/^[0-9a-f]{40}$/u).describe('a full commit id, 40 hexadecimal characters');
const version = type(/^\d{4}\.\d{2}\.\d{2}-[0-9a-f]{8}$/u).describe(
  'a version such as 2026.12.14-a05afce5',
);
const digest = type(/^sha256:[0-9a-f]{64}$/u).describe('sha256: and 64 hexadecimal characters');

// Each lists its fields whole: a schema that `merge` makes lets unknown fields through.
const approved = {
  '+': 'reject',
  app: 'string > 0',
  version,
  commit,
  /** What main had when the owner approved; left out for a first release. */
  'replaces?': { '+': 'reject', version, commit },
  at: 'string.date.iso',
} as const;
const platformRelease = type({
  '+': 'reject',
  commit,
  version,
  'approval?': approved,
});
const appRelease = type({
  '+': 'reject',
  commit,
  version,
  digest,
  'approval?': { ...approved, digest },
});

/** An app releases an image, by its digest; a unit of the platform releases manifests alone. */
const releaseSchemas = { app: appRelease, platform: platformRelease } as const;

/**
 * Reads a release file by its form alone: whether its commit is on main, its version that of its
 * commit and its approval one that fits is for the caller to judge.
 */
export function readReleaseFile<Kind extends keyof typeof releaseSchemas>(
  kind: Kind,
  text: string,
): PuniValueOrProblem<(typeof releaseSchemas)[Kind]['infer']> {
  let given: unknown;
  try {
    given = JSON.parse(text);
  } catch (cause) {
    if (!isSyntaxError(cause)) throw cause;
    return { problem: 'is not JSON' };
  }
  const read = releaseSchemas[kind](given);
  return read instanceof type.errors ? { problem: read.summary } : { value: read };
}
