import { expect, onTestFinished, test } from 'bun:test';
import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

const indexPath = new URL('./index.ts', import.meta.url).pathname;
const nodeFileSystemPath = new URL(
  '../../adapters/src/node-file-system.repository.ts',
  import.meta.url,
).pathname;

async function loadLibrary() {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  return import('./index');
}

function scratchDirectory(): string {
  const scratch = mkdtempSync(join(tmpdir(), 'puni-lock-'));
  onTestFinished(() => {
    rmSync(scratch, { recursive: true, force: true });
  });
  return scratch;
}

/** The machine's own files through node:fs, as far as a lock reads and writes them. */
const hostFiles = {
  readText: (path: string) => readFileSync(path, 'utf8'),
  readLink: (path: string) => readlinkSync(path),
  writeNew(path: string, text: string) {
    writeFileSync(path, text, { flag: 'wx', mode: 0o600 });
  },
  write(path: string, text: string) {
    writeFileSync(`${path}.next`, text, { mode: 0o600 });
    renameSync(`${path}.next`, path);
  },
  remove(path: string) {
    unlinkSync(path);
  },
  list: (path: string) =>
    readdirSync(path, { withFileTypes: true }).map((entry) => ({
      name: entry.name,
      kind: entry.isFile() ? ('file' as const) : ('other' as const),
    })),
};

/** The owner of a process of this machine that has ended. */
async function goneOwner(): Promise<string> {
  const { readProcessOwner, isProcessOwnerGone } = await loadLibrary();
  const [boot, namespace, , started] = readProcessOwner(hostFiles).split(' ');
  const ended = Bun.spawn(['true']);
  await ended.exited;
  const owner = [boot, namespace, String(ended.pid), started].join(' ');
  expect(isProcessOwnerGone(owner, hostFiles)).toBe(true);
  return owner;
}

// Starts trying at `startAt`, reports its attempt, and runs until `release` exists, so that no
// taker finds another gone while the test still looks. The report is written beside its path and
// renamed into place, so the test never reads it empty or half-written.
const taker = `
import { renameSync } from 'node:fs';
import { createNodeFileSystem } from ${JSON.stringify(nodeFileSystemPath)};
import { readProcessOwner, tryTakeLock } from ${JSON.stringify(indexPath)};
const [lock, startAt, report, release] = process.argv.slice(2);
const files = createNodeFileSystem();
const owner = readProcessOwner(files);
while (Date.now() < Number(startAt)) {
  // Every taker starts at once.
}
const attempt = tryTakeLock(files, lock, owner);
const writing = report + '.writing';
await Bun.write(writing, JSON.stringify({ owner, attempt }));
renameSync(writing, report);
const deadline = Date.now() + 30000;
while (!(await Bun.file(release).exists()) && Date.now() < deadline) await Bun.sleep(5);
`;

interface PuniTakerReport {
  readonly owner: string;
  readonly attempt: { readonly kind: string; readonly path?: string; readonly owner?: string };
}

/** Starts a taker of `lock` at `startAt`; `release` ends it. */
function startTaker(scratch: string, lock: string, startAt: number, release: string) {
  const report = join(scratch, `report-${String(Math.random()).slice(2)}.json`);
  const child = Bun.spawn([process.execPath, 'taker.ts', lock, String(startAt), report, release], {
    cwd: scratch,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  onTestFinished(() => {
    child.kill();
  });
  return { child, report };
}

/** What a taker reported, once it has. */
async function reportOf({ child, report }: ReturnType<typeof startTaker>) {
  const deadline = Date.now() + 30_000;
  while (!existsSync(report) && child.exitCode === null && Date.now() < deadline) {
    await Bun.sleep(5);
  }
  if (!existsSync(report)) {
    const stderr = await new Response(child.stderr).text();
    throw new Error(`a taker reported nothing: ${stderr}`);
  }
  return JSON.parse(readFileSync(report, 'utf8')) as PuniTakerReport;
}

/** Ends takers through `release` and expects each to end cleanly. */
async function endTakers(release: string, takers: readonly ReturnType<typeof startTaker>[]) {
  writeFileSync(release, '');
  for (const { child } of takers) {
    const [stderr, exitCode] = await Promise.all([new Response(child.stderr).text(), child.exited]);
    expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: '' });
  }
}

test('[p20] two takers of one stale lock: exactly one holds it', async () => {
  const { replaceGuardPathOf } = await loadLibrary();
  const scratch = scratchDirectory();
  await Bun.write(join(scratch, 'taker.ts'), taker);
  const stale = await goneOwner();
  const startAt = Date.now() + 2000;
  const runs = Array.from({ length: 4 }, (_, pair) => {
    const directory = join(scratch, `pair-${String(pair)}`);
    mkdirSync(directory);
    const lock = join(directory, 'test-services-local.lock');
    writeFileSync(lock, stale, { mode: 0o600 });
    const release = join(directory, 'release');
    const takers = [0, 1].map(() => startTaker(scratch, lock, startAt, release));
    return { lock, release, takers };
  });
  for (const { lock, release, takers } of runs) {
    const reports = await Promise.all(takers.map(reportOf));
    expect(reports.map(({ attempt }) => attempt.kind).sort()).toEqual(['held', 'taken']);
    const holder = reports.find(({ attempt }) => attempt.kind === 'taken');
    const waiter = reports.find(({ attempt }) => attempt.kind === 'held');
    expect(readFileSync(lock, 'utf8')).toBe(holder?.owner ?? 'no holder');
    expect(waiter?.attempt.owner).toBe(holder?.owner ?? 'no holder');
    expect(readFileSync(replaceGuardPathOf(lock, [stale]), 'utf8')).toBe(
      holder?.owner ?? 'no holder',
    );
    await endTakers(release, takers);
  }
}, 90_000);

test('[p20] two recoverers of one stale guard: exactly one holds the lock, and a third does not take it', async () => {
  const { replaceGuardPathOf } = await loadLibrary();
  const scratch = scratchDirectory();
  await Bun.write(join(scratch, 'taker.ts'), taker);
  const stale = await goneOwner();
  const staleCreator = await goneOwner();
  expect(staleCreator).not.toBe(stale);
  const runs = Array.from({ length: 4 }, (_, pair) => {
    const directory = join(scratch, `pair-${String(pair)}`);
    mkdirSync(directory);
    const lock = join(directory, 'test-services-local.lock');
    writeFileSync(lock, stale, { mode: 0o600 });
    writeFileSync(replaceGuardPathOf(lock, [stale]), staleCreator, { mode: 0o600 });
    return { lock, release: join(directory, 'release') };
  });
  const startAt = Date.now() + 2000;
  const started = runs.map(({ lock, release }) => ({
    lock,
    release,
    takers: [0, 1].map(() => startTaker(scratch, lock, startAt, release)),
  }));
  for (const { lock, release, takers } of started) {
    const reports = await Promise.all(takers.map(reportOf));
    expect(reports.map(({ attempt }) => attempt.kind).sort()).toEqual(['held', 'taken']);
    const holder = reports.find(({ attempt }) => attempt.kind === 'taken')?.owner ?? 'no holder';
    expect(readFileSync(lock, 'utf8')).toBe(holder);
    expect(readFileSync(replaceGuardPathOf(lock, [stale, staleCreator]), 'utf8')).toBe(holder);
    // The first guard is left as it was: no guard is removed during a takeover.
    expect(readFileSync(replaceGuardPathOf(lock, [stale]), 'utf8')).toBe(staleCreator);
    const third = startTaker(scratch, lock, Date.now(), release);
    expect((await reportOf(third)).attempt).toEqual({ kind: 'held', path: lock, owner: holder });
    expect(readFileSync(lock, 'utf8')).toBe(holder);
    await endTakers(release, [...takers, third]);
  }
}, 90_000);

test('[p20] leftover guards are removed under a live lock, and only by its holder', async () => {
  const { readProcessOwner, removeLeftoverGuards, replaceGuardPathOf, tryTakeLock, releaseLock } =
    await loadLibrary();
  const scratch = scratchDirectory();
  const lock = join(scratch, 'test-services-local.lock');
  const other = join(scratch, 'test-services-m4.lock');
  const stale = await goneOwner();
  const staleCreator = await goneOwner();
  const own = readProcessOwner(hostFiles);
  writeFileSync(lock, stale);
  writeFileSync(replaceGuardPathOf(lock, [stale]), staleCreator);
  writeFileSync(replaceGuardPathOf(other, [stale]), staleCreator);
  expect(tryTakeLock(hostFiles, lock, own)).toEqual({ kind: 'taken' });
  const guards = [
    replaceGuardPathOf(lock, [stale]),
    replaceGuardPathOf(lock, [stale, staleCreator]),
  ];
  for (const guard of guards) expect(existsSync(guard)).toBe(true);
  const notHolding = (caught: unknown): boolean =>
    caught instanceof Error && caught.message.includes(lock) && caught.message.includes(own);
  assert.throws(() => removeLeftoverGuards(hostFiles, lock, stale), notHolding);
  expect(removeLeftoverGuards(hostFiles, lock, own).toSorted()).toEqual(guards.toSorted());
  // Another target's guards are its own lock's to remove.
  expect(readdirSync(scratch).toSorted()).toEqual(
    ['test-services-local.lock', basename(replaceGuardPathOf(other, [stale]))].toSorted(),
  );
  releaseLock(hostFiles, lock, own);
  expect(existsSync(lock)).toBe(false);
  writeFileSync(lock, 'another owner');
  assert.throws(
    () => {
      releaseLock(hostFiles, lock, own);
    },
    (caught: unknown) =>
      caught instanceof Error &&
      caught.message.includes(lock) &&
      caught.message.includes('another owner'),
  );
});

test('[p20] an invalid default target names the pattern', async () => {
  const { readServiceTargets } = await loadLibrary();
  const targets = { m4: { ssh: 'm4docker' } };
  for (const named of ['M4', 'm4/..', '..', 'a'.repeat(25), '']) {
    await assert.rejects(
      readServiceTargets({ read: () => Promise.resolve({ default: named, targets }) }),
      (caught: unknown) =>
        caught instanceof Error &&
        caught.message.includes(JSON.stringify(named)) &&
        caught.message.includes('^[a-z][a-z0-9-]{0,23}$'),
    );
  }
});
