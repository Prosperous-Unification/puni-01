import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { throws } from 'node:assert/strict';
import { createNodeFileSystem } from '@puni-monorepo/shared-adapters';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { removeScratchDirectoriesAfterEach } from '@puni-monorepo/shared-testing';

const scratch = removeScratchDirectoriesAfterEach();
const writer = new URL('./answers-writer.test-host.ts', import.meta.url).pathname;
const rounds = 30;

/** Entries every file begins with, so many that reading it takes the two processes a while. */
const earlier = Array.from({ length: 800 }, (_, n) =>
  JSON.stringify(
    n === 0
      ? { kind: 'pinned', roots: ['/w/pinned'], ticket: 2 }
      : { id: `earlier${String(n)}`, ticket: 2, kind: 'defer', question: 'Q', version: 1 },
  ),
);
const begin = (root: string, cut = '') => {
  for (let n = 0; n < rounds; n += 1) {
    writeFileSync(fileOf(root, n), `${earlier.join('\n')}\n${cut}`);
  }
};

/** Runs a writer of each kind at once over `rounds` files, and answers what each was told was kept. */
async function write(root: string, ...kinds: readonly ('answer' | 'taken')[]) {
  const start = String(Date.now() + 1500);
  const children = kinds.map((kind, index) => {
    const name = `${kind}${String(index)}`;
    const args = [root, 'run', String(rounds), name, kind, start];
    return Bun.spawn([process.execPath, writer, ...args], { stdout: 'pipe', stderr: 'inherit' });
  });
  return Promise.all(
    children.map(async (child) => JSON.parse(await new Response(child.stdout).text()) as string[]),
  );
}

const fileOf = (root: string, n: number) => join(root, `run${String(n)}.answers.jsonl`);
const idsIn = (root: string, n: number) =>
  readFileSync(fileOf(root, n), 'utf8')
    .split('\n')
    .slice(earlier.length, -1)
    .map((line) => JSON.parse(line) as { kind: string; id?: string })
    .map(({ kind, id = kind }) => id);

test('two processes that repair one cut line lose no answer of either', async () => {
  const root = scratch.createDirectory('puni-writers-');
  begin(root, '{"id":"cut');
  const kept = await write(root, 'answer', 'answer');
  expect(kept.map(({ length }) => length)).toEqual([rounds, rounds]);
  for (let n = 0; n < rounds; n += 1) {
    expect(idsIn(root, n).sort()).toEqual([`answer0-${String(n)}`, `answer1-${String(n)}`]);
  }
});

test('an answer a process was told was kept comes before the closing another process wrote', async () => {
  const root = scratch.createDirectory('puni-writers-');
  begin(root);
  const [answers = []] = await write(root, 'answer', 'taken');
  for (let n = 0; n < rounds; n += 1) {
    const ids = idsIn(root, n);
    const wasTold = answers.includes(`answer0-${String(n)}`);
    expect(ids).toEqual([...(wasTold ? [`answer0-${String(n)}`] : []), 'taken']);
  }
});

test('a process killed while it holds the lock leaves it free, and one that lives does not', async () => {
  const root = scratch.createDirectory('puni-lock-');
  const lock = join(root, 'a.lock');
  const holder = new URL('./lock-holder.test-host.ts', import.meta.url).pathname;
  const child = Bun.spawn([process.execPath, holder, lock], { stdout: 'pipe' });
  await child.stdout.getReader().read();
  const other = new Database(lock);
  throws(() => other.run('BEGIN EXCLUSIVE'), /locked/u);
  other.close();
  child.kill('SIGKILL');
  await child.exited;
  expect(createNodeFileSystem().withLock(lock, () => 'mine')).toBe('mine');
});
