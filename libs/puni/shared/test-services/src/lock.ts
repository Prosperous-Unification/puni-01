import { errnoOf } from '@puni-monorepo/shared-failures';
import type { PuniFileSystem } from './contract';
import { PuniServiceLockNotHeld } from './failures';
import { isProcessOwnerFromEarlierBoot, isProcessOwnerGone } from './owner';

type PuniOwnerFiles = Pick<PuniFileSystem, 'readText' | 'readLink'>;
type PuniLockFiles = PuniOwnerFiles & Pick<PuniFileSystem, 'writeNew' | 'write'>;

/**
 * One attempt at a lock: taken, or held by `owner`, which is undefined when the file was released
 * while it was read. Waiting is the caller's: a domain function never waits.
 */
export type PuniLockAttempt =
  | { readonly kind: 'taken' }
  | { readonly kind: 'held'; readonly path: string; readonly owner: string | undefined };

const taken: PuniLockAttempt = { kind: 'taken' };
const held = (path: string, owner: string | undefined): PuniLockAttempt => ({
  kind: 'held',
  path,
  owner,
});

const ownerOnlyFile = 0o600;
const fnvOffset = 0xcbf29ce484222325n;
const fnvPrime = 0x100000001b3n;
const sixtyFourBits = (1n << 64n) - 1n;

/** FNV-1a over the UTF-8 of `text`, in 16 hex digits: short and safe in a file name. */
function shortHashOf(text: string): string {
  let hash = fnvOffset;
  for (const byte of new TextEncoder().encode(text)) {
    hash = ((hash ^ BigInt(byte)) * fnvPrime) & sixtyFourBits;
  }
  return hash.toString(16).padStart(16, '0');
}

/**
 * The guard that lets one process replace the lock `lock` of the gone owners `gone`: the lock's
 * recorded owner first, then each guard creator found gone in turn, as `<lock>.replace-<h(X)>`,
 * `<lock>.replace-<h(X)>-<h(Y)>` and so on. Each gone owner is unique, so each guard names one
 * contest that exactly one process wins.
 */
export function replaceGuardPathOf(lock: string, gone: readonly string[]): string {
  return `${lock}.replace-${gone.map(shortHashOf).join('-')}`;
}

const isStale = (files: PuniOwnerFiles, owner: string): boolean =>
  isProcessOwnerGone(owner, files) || isProcessOwnerFromEarlierBoot(owner, files);

/** Creates `path` holding `owner`, owner-only, unless anything is there; answers whether it did. */
function tryCreateExclusively(files: PuniLockFiles, path: string, owner: string): boolean {
  try {
    files.writeNew(path, owner);
    return true;
  } catch (cause) {
    if (errnoOf(cause) === 'EEXIST') return false;
    throw cause;
  }
}

/** The owner `path` names; undefined when the file is gone. */
function ownerAt(files: Pick<PuniFileSystem, 'readText'>, path: string): string | undefined {
  try {
    return files.readText(path);
  } catch (cause) {
    if (errnoOf(cause) === 'ENOENT') return undefined;
    throw cause;
  }
}

/** Taken only if the lock `path` names `owner` once written: proceed only if it does. */
function confirmedAttempt(files: PuniLockFiles, path: string, owner: string): PuniLockAttempt {
  const named = ownerAt(files, path);
  return named === owner ? taken : held(path, named);
}

/**
 * Replaces the lock `path` of the stale owner `stale` for `owner`. Only the creator of a guard may
 * replace it, and only while the lock still names `stale`; no guard is removed here. A guard whose
 * creator lives leaves the lock to that creator; one whose creator is gone is a new contest keyed
 * by that creator too. Once a lock stops naming a gone owner it never names it again, so a guard
 * created after the lock was replaced, or removed as leftover, replaces nothing.
 */
function replaceStaleLock(
  files: PuniLockFiles,
  path: string,
  owner: string,
  stale: string,
): PuniLockAttempt {
  const gone = [stale];
  for (;;) {
    const guard = replaceGuardPathOf(path, gone);
    if (tryCreateExclusively(files, guard, owner)) {
      const named = ownerAt(files, path);
      if (named !== stale) return held(path, named);
      files.write(path, owner, ownerOnlyFile);
      return confirmedAttempt(files, path, owner);
    }
    const creator = ownerAt(files, guard);
    // Leftover guards are removed only under a live lock, which no longer names `stale`.
    if (creator === undefined) return held(path, ownerAt(files, path));
    if (!isStale(files, creator)) return held(path, creator);
    const named = ownerAt(files, path);
    if (named !== stale) return held(path, named);
    gone.push(creator);
  }
}

/**
 * One attempt to take the lock file `path` for `owner` (as readProcessOwner names a process):
 * created exclusively, owner-only; a lock whose owner is gone or was recorded under an earlier
 * boot of this machine is replaced at once through {@link replaceGuardPathOf}'s guards; any other
 * is held, with its owner, or with the live creator of the guard that is replacing it.
 */
export function tryTakeLock(files: PuniLockFiles, path: string, owner: string): PuniLockAttempt {
  if (tryCreateExclusively(files, path, owner)) return confirmedAttempt(files, path, owner);
  const holder = ownerAt(files, path);
  if (holder === undefined) {
    // Released between the two steps: the lock is free, so creating it again is the same attempt.
    if (tryCreateExclusively(files, path, owner)) return confirmedAttempt(files, path, owner);
    return held(path, ownerAt(files, path));
  }
  if (!isStale(files, holder)) return held(path, holder);
  return replaceStaleLock(files, path, owner, holder);
}

/** Refuses unless the lock `path` names `owner` and `owner` still runs: the caller holds it. */
function requireHeld(files: PuniOwnerFiles, path: string, owner: string): void {
  const found = ownerAt(files, path);
  if (found !== owner || isStale(files, owner)) {
    throw new PuniServiceLockNotHeld({
      details: { path, owner, found: found ?? 'nothing: the file is gone' },
    });
  }
}

/** Releases the lock `owner` took; one that no longer names it was taken from it, a fault. */
export function releaseLock(
  files: PuniOwnerFiles & Pick<PuniFileSystem, 'remove'>,
  path: string,
  owner: string,
): void {
  requireHeld(files, path, owner);
  files.remove(path);
}

/**
 * Removes the replace guards takeovers of the lock `path` left, answering their paths. Only up,
 * down and sweep call it, holding the lock as the live `owner`: no takeover competes with a live
 * lock, so none of these guards is still in use.
 */
export function removeLeftoverGuards(
  files: PuniOwnerFiles & Pick<PuniFileSystem, 'list' | 'remove'>,
  path: string,
  owner: string,
): readonly string[] {
  requireHeld(files, path, owner);
  const slash = path.lastIndexOf('/');
  const directory = path.slice(0, slash);
  const guardPrefix = `${path.slice(slash + 1)}.replace-`;
  const removed: string[] = [];
  for (const { name, kind } of files.list(directory)) {
    if (kind !== 'file' || !name.startsWith(guardPrefix)) continue;
    const guard = `${directory}/${name}`;
    try {
      files.remove(guard);
      removed.push(guard);
    } catch (cause) {
      if (errnoOf(cause) !== 'ENOENT') throw cause;
    }
  }
  return removed;
}
