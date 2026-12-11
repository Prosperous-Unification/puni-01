import { lstatSync, mkdtempSync, readlinkSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isMissingPath } from '@puni-monorepo/shared-failures';
import type { PuniScratch, PuniTreeDifference } from '@puni-monorepo/shared-ports';
import { gitDefaults, gitTimeLimit, runGitAwaited } from './bun-git-run.repository';
import { PuniToolFailed } from './failures';

function gitFailure(directory: string, args: readonly string[], stderr: string): Error {
  return new PuniToolFailed({
    details: { tool: 'git', reason: `git ${args.join(' ')} failed in ${directory}: ${stderr}` },
  });
}

/** Git's stdout as bytes, since a text read drops a leading byte-order mark and merges bad bytes. */
async function gitBytes(directory: string, args: readonly string[]): Promise<Uint8Array> {
  let child;
  try {
    child = Bun.spawn(['git', '-C', directory, ...args], {
      env: { ...process.env, ...gitDefaults },
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
    });
  } catch (cause) {
    throw new PuniToolFailed({
      details: { tool: 'git', reason: 'git could not be started; is it on the PATH?' },
      cause,
    });
  }
  const ended = { late: false };
  const timer = setTimeout(() => {
    ended.late = true;
    child.kill('SIGKILL');
  }, gitTimeLimit);
  try {
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).arrayBuffer(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    if (ended.late) {
      throw gitFailure(directory, args, `killed after ${String(gitTimeLimit / 1000)} s`);
    }
    if (code !== 0) throw gitFailure(directory, args, stderr.trim());
    return new Uint8Array(stdout);
  } finally {
    clearTimeout(timer);
  }
}

async function gitText(
  directory: string,
  args: readonly string[],
  env: Readonly<Record<string, string>>,
): Promise<string> {
  const run = await runGitAwaited(directory, args, env);
  if (run.code !== 0) throw gitFailure(directory, args, run.stderr);
  return run.stdout;
}

const strictUtf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

// RFC 3629's multi-byte characters, by their first byte.
const multiByteLeads = [
  { firstLead: 0xc2, lastLead: 0xdf, length: 2, secondLow: 0x80, secondHigh: 0xbf },
  { firstLead: 0xe0, lastLead: 0xe0, length: 3, secondLow: 0xa0, secondHigh: 0xbf },
  { firstLead: 0xe1, lastLead: 0xec, length: 3, secondLow: 0x80, secondHigh: 0xbf },
  { firstLead: 0xed, lastLead: 0xed, length: 3, secondLow: 0x80, secondHigh: 0x9f },
  { firstLead: 0xee, lastLead: 0xef, length: 3, secondLow: 0x80, secondHigh: 0xbf },
  { firstLead: 0xf0, lastLead: 0xf0, length: 4, secondLow: 0x90, secondHigh: 0xbf },
  { firstLead: 0xf1, lastLead: 0xf3, length: 4, secondLow: 0x80, secondHigh: 0xbf },
  { firstLead: 0xf4, lastLead: 0xf4, length: 4, secondLow: 0x80, secondHigh: 0x8f },
] as const;

const isContinuation = (byte: number | undefined): boolean =>
  byte !== undefined && byte >= 0x80 && byte <= 0xbf;

/** 0 where the bytes at `at` are no UTF-8 character. */
function characterLength(bytes: Uint8Array, at: number): number {
  const lead = bytes[at] ?? 0;
  if (lead < 0x80) return 1;
  const kind = multiByteLeads.find(
    ({ firstLead, lastLead }) => lead >= firstLead && lead <= lastLead,
  );
  if (kind === undefined) return 0;
  const second = bytes[at + 1];
  if (second === undefined || second < kind.secondLow || second > kind.secondHigh) return 0;
  for (let next = at + 2; next < at + kind.length; next += 1) {
    if (!isContinuation(bytes[next])) return 0;
  }
  return kind.length;
}

const escapedByte = (byte: number): string =>
  `\\x${byte.toString(16).toUpperCase().padStart(2, '0')}`;

function pathOf(bytes: Uint8Array): { readonly path: string; readonly unrepresentable?: true } {
  let path = '';
  let unrepresentable = false;
  for (let at = 0; at < bytes.length;) {
    const length = characterLength(bytes, at);
    if (length === 0) {
      path += escapedByte(bytes[at] ?? 0);
      unrepresentable = true;
      at += 1;
    } else {
      path += strictUtf8
        .decode(bytes.subarray(at, at + length))
        .replaceAll('\\', escapedByte(0x5c));
      at += length;
    }
  }
  return unrepresentable ? { path, unrepresentable } : { path: strictUtf8.decode(bytes) };
}

interface PuniRawDifference {
  readonly oldMode: string;
  readonly newMode: string;
  readonly oldId: string;
  readonly newId: string;
  readonly status: string;
  readonly path: Uint8Array;
}

/** `diff-tree -r -z` raw output: `:<mode> <mode> <id> <id> <status>`, NUL, the path, NUL. */
function rawDifferences(output: Uint8Array): readonly PuniRawDifference[] {
  const fields: Uint8Array[] = [];
  for (let start = 0; start < output.length;) {
    const end = output.indexOf(0, start);
    const stop = end === -1 ? output.length : end;
    fields.push(output.subarray(start, stop));
    start = stop + 1;
  }
  const differences: PuniRawDifference[] = [];
  for (let at = 0; at + 1 < fields.length; at += 2) {
    const header = new TextDecoder().decode(fields[at]);
    const [oldMode = '', newMode = '', oldId = '', newId = '', status = ''] = header
      .slice(1)
      .split(' ');
    differences.push({
      oldMode,
      newMode,
      oldId,
      newId,
      status,
      path: fields[at + 1] ?? new Uint8Array(),
    });
  }
  return differences;
}

function holdsDependencyLink(root: string, directory: string): boolean {
  const link = join(directory, 'node_modules');
  try {
    if (!lstatSync(link).isSymbolicLink()) return false;
    return readlinkSync(link) === realpathSync(join(root, 'node_modules'));
  } catch (cause) {
    if (isMissingPath(cause)) return false;
    throw cause;
  }
}

// An index read from the reviewed tree, as snapshot capture's is, so untracked files count.
async function finalTree({ source, directory, tree }: PuniScratch): Promise<string> {
  const scratchIndex = mkdtempSync(join(tmpdir(), 'puni-differences-'));
  try {
    const index = { GIT_INDEX_FILE: join(scratchIndex, 'index') };
    await gitText(directory, ['read-tree', tree], index);
    await gitText(directory, ['add', '--all', '--', ':(top)'], index);
    // Dropped after adding, as naming a path .gitignore ignores makes git add fail.
    if (holdsDependencyLink(source.root, directory)) {
      await gitText(
        directory,
        ['rm', '--cached', '-q', '--ignore-unmatch', '--', ':(top,literal)node_modules'],
        index,
      );
    }
    return await gitText(directory, ['write-tree'], index);
  } finally {
    rmSync(scratchIndex, { recursive: true, force: true });
  }
}

const nestedRepository = '160000';

async function differenceOf(
  directory: string,
  raw: PuniRawDifference,
): Promise<PuniTreeDifference> {
  const named = pathOf(raw.path);
  if (raw.status === 'D') return { kind: 'deleted', ...named };
  if (raw.status !== 'A') {
    // Two trees, renames off: what is neither added nor deleted is modified or changed in type.
    if (raw.status !== 'M' && raw.status !== 'T') {
      throw new PuniToolFailed({
        details: {
          tool: 'git',
          reason: `git diff-tree gave ${named.path} the status ${raw.status}, which two trees never have`,
        },
      });
    }
    return {
      kind: 'changed',
      ...named,
      contentChanged: raw.oldId !== raw.newId,
      modeChanged: raw.oldMode !== raw.newMode,
    };
  }
  const content =
    raw.newMode === nestedRepository
      ? raw.newId
      : Buffer.from(await gitBytes(directory, ['cat-file', 'blob', raw.newId])).toString('base64');
  return { kind: 'added', ...named, mode: raw.newMode, content };
}

/** `scratch`'s {@link PuniTreeDifference}s from its reviewed tree, Git's output read as bytes. */
export async function treeDifferencesOf(
  scratch: PuniScratch,
): Promise<readonly PuniTreeDifference[]> {
  const after = await finalTree(scratch);
  const output = await gitBytes(scratch.directory, [
    'diff-tree',
    '-r',
    '-z',
    '--no-renames',
    scratch.tree,
    after,
  ]);
  const differences: PuniTreeDifference[] = [];
  for (const raw of rawDifferences(output)) {
    differences.push(await differenceOf(scratch.directory, raw));
  }
  return differences;
}
