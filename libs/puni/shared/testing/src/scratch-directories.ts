import { afterAll, afterEach } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import {
  PuniScratchPrefixRefused,
  PuniScratchRemovalRefused,
  PuniTemporaryDirectoryUnresolved,
} from './failures';
import { errnoOf } from '@puni-monorepo/shared-failures';

const scratchRootName = /^puni-test-(\d+)-[A-Za-z0-9]{6}$/u;

let resolvedTemporaryDirectory: string | undefined;

function resolveTemporaryDirectory(): string {
  if (resolvedTemporaryDirectory !== undefined) return resolvedTemporaryDirectory;
  const temporaryDirectory = tmpdir();
  if (!isAbsolute(temporaryDirectory)) {
    const details = { temporaryDirectory, reason: 'it is not an absolute path' };
    throw new PuniTemporaryDirectoryUnresolved({ details });
  }
  try {
    resolvedTemporaryDirectory = realpathSync(temporaryDirectory);
  } catch (cause) {
    const details = { temporaryDirectory, reason: 'it does not exist or cannot be read' };
    throw new PuniTemporaryDirectoryUnresolved({ details, cause });
  }
  return resolvedTemporaryDirectory;
}

function resolveThroughDeepestExistingAncestor(path: string): string {
  const missingSegments: string[] = [];
  let deepestExistingAncestor = path;
  while (!existsSync(deepestExistingAncestor)) {
    missingSegments.unshift(basename(deepestExistingAncestor));
    deepestExistingAncestor = dirname(deepestExistingAncestor);
  }
  return join(realpathSync(deepestExistingAncestor), ...missingSegments);
}

/** The final component is kept: `rmSync` removes a final symlink, never its target. */
function resolveParentKeepingFinalComponent(path: string): string {
  const lexical = resolve(path);
  const parent = dirname(lexical);
  if (parent === lexical) return lexical;
  return join(resolveThroughDeepestExistingAncestor(parent), basename(lexical));
}

function listSegmentsBelow(resolved: string, temporaryDirectory: string): string[] | undefined {
  if (!resolved.startsWith(`${temporaryDirectory}${sep}`)) return undefined;
  return resolved.slice(temporaryDirectory.length + 1).split(sep);
}

export function resolveRemovableScratchPath(path: string): string {
  const refuse = (reason: string) => new PuniScratchRemovalRefused({ details: { path, reason } });
  if (!isAbsolute(path)) throw refuse('it is not an absolute path');
  const temporaryDirectory = resolveTemporaryDirectory();
  const resolved = resolveParentKeepingFinalComponent(path);
  const [rootName = '', ...below] = listSegmentsBelow(resolved, temporaryDirectory) ?? [];
  if (below.length === 0 || scratchRootName.exec(rootName)?.[1] !== String(process.pid)) {
    throw refuse(
      `it resolves to ${resolved}, not strictly below a puni-test-${String(process.pid)}- scratch root in ${temporaryDirectory}`,
    );
  }
  return resolved;
}

export function removeScratchPath(path: string): void {
  rmSync(resolveRemovableScratchPath(path), { recursive: true, force: true });
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (cause) {
    if (errnoOf(cause) === 'ESRCH') return false;
    if (errnoOf(cause) === 'EPERM') return true;
    throw cause;
  }
}

/** Links are left alone, since a directory they name may lie outside the scratch root. */
function makeDirectoriesWritable(directory: string): void {
  chmodSync(directory, 0o700);
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.isDirectory()) makeDirectoriesWritable(join(directory, entry.name));
  }
}

function removeScratchRoot(path: string): void {
  const temporaryDirectory = resolveTemporaryDirectory();
  const resolved = isAbsolute(path) ? resolveParentKeepingFinalComponent(path) : path;
  const segments = listSegmentsBelow(resolved, temporaryDirectory) ?? [];
  const pid = segments.length === 1 ? scratchRootName.exec(segments[0] ?? '')?.[1] : undefined;
  if (pid === undefined || (Number(pid) !== process.pid && isProcessAlive(Number(pid)))) {
    const reason = `it is not a scratch root of this process or of a process that has ended, directly in ${temporaryDirectory}`;
    throw new PuniScratchRemovalRefused({ details: { path, reason } });
  }
  try {
    rmSync(resolved, { recursive: true, force: true });
  } catch (cause) {
    if (errnoOf(cause) !== 'EACCES') throw cause;
    // A test killed before it gave back the access it had taken away left such a directory.
    makeDirectoriesWritable(resolved);
    rmSync(resolved, { recursive: true, force: true });
  }
}

let staleScratchRootsSwept = false;

/** False also for a root another process removed meanwhile. */
function isQuietSince(root: string, since: number): boolean {
  try {
    return statSync(root).mtimeMs < since;
  } catch (cause) {
    if (errnoOf(cause) === 'ENOENT') return false;
    throw cause;
  }
}

/**
 * A process in another PID namespace, such as an agent's sandbox, is not seen from this one, so a
 * root counts as left only once nothing in it has changed for this long as well.
 */
const quietBeforeSweepMs = 3_600_000;

function sweepStaleScratchRoots(temporaryDirectory: string): void {
  if (staleScratchRootsSwept) return;
  staleScratchRootsSwept = true;
  for (const entry of readdirSync(temporaryDirectory, { withFileTypes: true })) {
    const pid = scratchRootName.exec(entry.name)?.[1];
    if (pid === undefined || !entry.isDirectory() || Number(pid) === process.pid) continue;
    const root = join(temporaryDirectory, entry.name);
    if (!isQuietSince(root, Date.now() - quietBeforeSweepMs)) continue;
    if (!isProcessAlive(Number(pid))) removeScratchRoot(root);
  }
}

let scratchRoot: string | undefined;

let ownedDirectoryCount = 0;

/** Bun's test runner skips `process.on('exit')`, so the next run sweeps what an ended one left. */
function acquireScratchRoot(): string {
  if (scratchRoot !== undefined) return scratchRoot;
  const temporaryDirectory = resolveTemporaryDirectory();
  sweepStaleScratchRoots(temporaryDirectory);
  scratchRoot = mkdtempSync(join(temporaryDirectory, `puni-test-${String(process.pid)}-`));
  return scratchRoot;
}

export interface PuniScratchDirectoryOwner {
  createDirectory(prefix: string): string;
  removeCreatedDirectories(): void;
}

export function createScratchDirectoryOwner(): PuniScratchDirectoryOwner {
  const createdDirectories: string[] = [];
  return {
    createDirectory(prefix) {
      if (/[/\\]|\.\./u.test(prefix)) throw new PuniScratchPrefixRefused({ details: { prefix } });
      const root = acquireScratchRoot();
      let directory: string;
      try {
        directory = mkdtempSync(join(root, prefix));
      } catch (cause) {
        if (ownedDirectoryCount === 0) {
          removeScratchRoot(root);
          scratchRoot = undefined;
        }
        throw cause;
      }
      createdDirectories.push(directory);
      ownedDirectoryCount += 1;
      return directory;
    },
    removeCreatedDirectories() {
      for (
        let directory = createdDirectories.at(-1);
        directory !== undefined;
        directory = createdDirectories.at(-1)
      ) {
        removeScratchPath(directory);
        createdDirectories.pop();
        ownedDirectoryCount -= 1;
      }
      if (ownedDirectoryCount === 0 && scratchRoot !== undefined) {
        removeScratchRoot(scratchRoot);
        scratchRoot = undefined;
      }
    },
  };
}

export function removeScratchDirectoriesAfterEach(): PuniScratchDirectoryOwner {
  const owner = createScratchDirectoryOwner();
  afterEach(() => {
    owner.removeCreatedDirectories();
  });
  return owner;
}

/** Create directories in `beforeAll` or tests, never at collection, so a filtered run makes none. */
export function removeScratchDirectoriesAfterAll(): PuniScratchDirectoryOwner {
  const owner = createScratchDirectoryOwner();
  afterAll(() => {
    owner.removeCreatedDirectories();
  });
  return owner;
}
