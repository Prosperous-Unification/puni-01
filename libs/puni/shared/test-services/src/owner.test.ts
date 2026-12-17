import { expect, onTestFinished, test } from 'bun:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const indexPath = new URL('./index.ts', import.meta.url).pathname;
const boot = 'boot-1';
const namespace = 'pid:[4026531836]';

async function loadLibrary() {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  return import('./index');
}

/** /proc/<id>/stat of a process whose name holds spaces, with its start as the 22nd field. */
function statOf(id: string, started: string): string {
  const after = ['S', ...Array.from({ length: 18 }, (_, index) => String(index)), started, '0'];
  return `${id} (a name) with spaces) ${after.join(' ')}\n`;
}

/** A /proc where only the given processes run, and where reading `failing` fails with its code. */
function procOf(
  running: Readonly<Record<string, string>>,
  failing: Readonly<Record<string, string>> = {},
) {
  const texts: Record<string, string> = { '/proc/sys/kernel/random/boot_id': `${boot}\n` };
  for (const [id, started] of Object.entries(running))
    texts[`/proc/${id}/stat`] = statOf(id, started);
  texts['/proc/self/stat'] = statOf('7', running['7'] ?? '');
  return {
    readText(path: string): string {
      const text = texts[path];
      if (text !== undefined) return text;
      const code = Object.entries(failing).find(([id]) => path === `/proc/${id}/stat`)?.[1];
      throw Object.assign(new Error(`${path} cannot be read`), { code: code ?? 'ENOENT' });
    },
    readLink: () => namespace,
  };
}

test('[p20] an ended owner is gone, a live one and one of another pid namespace are not', async () => {
  const scratch = mkdtempSync(join(tmpdir(), 'puni-owner-'));
  onTestFinished(() => {
    rmSync(scratch, { recursive: true, force: true });
  });
  const script = `
import { readFileSync, readlinkSync } from 'node:fs';
import { isProcessOwnerGone, readProcessOwner } from ${JSON.stringify(indexPath)};
const files = { readText: (path) => readFileSync(path, 'utf8'), readLink: (path) => readlinkSync(path) };
const own = readProcessOwner(files);
const [boot, namespace, id, started] = own.split(' ');
const ended = Bun.spawn(['true']);
await ended.exited;
const owners = {
  itself: own,
  ended: [boot, namespace, String(ended.pid), started].join(' '),
  otherNamespace: [boot, 'pid:[1]', id, started].join(' '),
};
const gone = Object.fromEntries(Object.entries(owners).map(([key, owner]) => [key, isProcessOwnerGone(owner, files)]));
console.log(JSON.stringify({ pid: process.pid, id, gone }));
`;
  await Bun.write(join(scratch, 'owner.ts'), script);
  const child = Bun.spawn([process.execPath, 'owner.ts'], { cwd: scratch, stdout: 'pipe' });
  const [stdout, exitCode] = await Promise.all([new Response(child.stdout).text(), child.exited]);
  expect(exitCode).toBe(0);
  const { pid, id, gone } = JSON.parse(stdout) as { pid: number; id: string; gone: unknown };
  expect(id).toBe(String(pid));
  expect(gone).toEqual({ itself: false, ended: true, otherNamespace: false });
}, 30_000);

test('[p20] names the reader by this start of the machine, its namespace, id and start time', async () => {
  const { readProcessOwner } = await loadLibrary();
  expect(readProcessOwner(procOf({ '7': '900' }))).toBe(`${boot} ${namespace} 7 900`);
});

test('[p20] judges gone only an owner of this machine and namespace whose process is not there', async () => {
  const { isProcessOwnerGone } = await loadLibrary();
  const files = procOf({ '7': '900', '8': '950' }, { '9': 'ESRCH' });
  const isGone = {
    [`${boot} ${namespace} 8 950`]: false,
    [`${boot} ${namespace} 8 951`]: true,
    [`${boot} ${namespace} 5 950`]: true,
    [`${boot} ${namespace} 9 950`]: true,
    [`boot-2 ${namespace} 5 950`]: false,
    [`${boot} pid:[1] 5 950`]: false,
    [`${boot} ${namespace} ../1 950`]: false,
    [`${boot} ${namespace} 5`]: false,
    '': false,
  };
  for (const [owner, expected] of Object.entries(isGone)) {
    expect([owner, isProcessOwnerGone(owner, files)]).toEqual([owner, expected]);
  }
});

test('[p30] passes on a failure to read a process other than its absence', async () => {
  const { isProcessOwnerGone } = await loadLibrary();
  const files = procOf({ '7': '900' }, { '5': 'EACCES' });
  assert.throws(
    () => isProcessOwnerGone(`${boot} ${namespace} 5 950`, files),
    /\/proc\/5\/stat cannot be read/u,
  );
});
