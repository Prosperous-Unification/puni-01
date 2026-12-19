import { afterEach, describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createBunProcessRunner } from './bun-process-runner.repository';
import type { PuniTestSource } from '@puni-monorepo/shared-ports';
import type { PuniGitTestRunOptions } from './git-test-runs.repository';
import { createWorkingTreeDigest } from './working-tree-digest.repository';

const identity = {
  GIT_AUTHOR_NAME: 'fixture',
  GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
  GIT_COMMITTER_NAME: 'fixture',
  GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
};

const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

/** Runs git in `directory`, answering its trimmed output; throws, naming the command, if it fails. */
function git(directory: string, args: readonly string[]): string {
  const run = Bun.spawnSync(['git', '-C', directory, ...args], {
    env: { ...process.env, ...identity },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
}

/** A new repository whose one commit holds `files`, answering its root and that commit. */
function repository(files: Readonly<Record<string, string>>) {
  const root = mkdtempSync(join(tmpdir(), 'puni-test-runs-'));
  directories.push(root);
  git(root, ['init', '-q', '-b', 'main']);
  for (const [path, content] of Object.entries({ 'README.md': 'base\n', ...files })) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  git(root, ['add', '.']);
  git(root, ['commit', '-q', '-m', 'base']);
  return { root, commit: git(root, ['rev-parse', 'HEAD']) };
}

/** The adapter, imported here so that its absence fails these tests rather than their file. */
async function testRuns(options?: PuniGitTestRunOptions) {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { createGitTestRuns } = await import('./git-test-runs.repository');
  return createGitTestRuns(options);
}

const lines = (...text: readonly string[]) => [...text, ''].join('\n');

const workingTreeDigest = createWorkingTreeDigest({ processRunner: createBunProcessRunner() });

/** `source` with its root's working tree captured for the review run `runId`, as its start does. */
function withSnapshot(source: { readonly root: string; readonly commit: string }, runId = 'run-1') {
  const ref = `refs/puni/snapshots/${runId}`;
  const { digest, snapshotCommit } = workingTreeDigest.capture(source.root, source.commit, {
    runId,
    nonce: `${runId}-nonce`,
  });
  workingTreeDigest.publish(source.root, ref, snapshotCommit);
  return { ...source, snapshot: { ref, digest }, snapshotCommit };
}

/** What `change` leaves in a scratch of `source`, which is closed afterwards. */
async function differencesAfter(source: PuniTestSource, change: (directory: string) => void) {
  const runs = await testRuns();
  const scratch = await runs.openScratch(source);
  try {
    change(scratch.directory);
    return await runs.differences(scratch);
  } finally {
    await runs.closeScratch(scratch);
  }
}

/** Writes `content` at the file whose name, inside `directory`, is the bytes `name`. */
function writeNamed(directory: string, name: readonly number[], content: string | Uint8Array) {
  writeFileSync(Buffer.concat([Buffer.from(`${directory}/`), Buffer.from(name)]), content);
}

const base64 = (bytes: readonly number[] | string): string =>
  (typeof bytes === 'string' ? Buffer.from(bytes) : Buffer.from(bytes)).toString('base64');

/** A credential-shaped token, assembled so that no file holds it whole. */
const token = `${['gh', 'p_'].join('')}${'a1B2'.repeat(9)}`;

/** Bun's skipping test function, written so this file itself holds no skipped test. */
const skipped = ['test', 'skip'].join('.');

describe('[p20] createGitTestRuns', () => {
  test('a failing overlaid test returns its case name and message', async () => {
    const source = repository({});
    const outcome = await (
      await testRuns()
    ).run({
      source,
      selector: { kind: 'case', file: 'a.test.ts', title: 'adds (twice)' },
      expect: 'was 2',
      files: [
        {
          path: 'a.test.ts',
          content: lines(
            "import { test } from 'bun:test';",
            "test('adds (twice)', () => { throw new Error('the sum was 2, not 3'); });",
            "test('adds once', () => { throw new Error('a sibling'); });",
          ),
        },
      ],
    });
    expect(outcome).toEqual({
      kind: 'failed',
      cases: [
        { name: 'adds (twice)', message: 'the sum was 2, not 3', named: true, matched: true },
      ],
    });
  });

  test('a failing case message holding a tab, a carriage return and an escaped entity comes back as thrown, matching an expect that holds them', async () => {
    const source = repository({});
    const outcome = await (
      await testRuns()
    ).run({
      source,
      selector: { kind: 'case', file: 'a.test.ts', title: 'columns' },
      expect: 'a\tb\rc &#9;',
      files: [
        {
          path: 'a.test.ts',
          content: lines(
            "import { test } from 'bun:test';",
            "test('columns', () => { throw new Error('got a\\tb\\rc &#9;'); });",
          ),
        },
      ],
    });
    expect(outcome).toEqual({
      kind: 'failed',
      cases: [{ name: 'columns', message: 'got a\tb\rc &#9;', named: true, matched: true }],
    });
  });

  test('a failing case message holding a credential is returned scrubbed', async () => {
    const source = repository({});
    const outcome = await (
      await testRuns()
    ).run({
      source,
      selector: { kind: 'case', file: 'a.test.ts', title: 'signs in' },
      files: [
        {
          path: 'a.test.ts',
          content: lines(
            "import { test } from 'bun:test';",
            `test('signs in', () => { throw new Error('refused ${token} at login'); });`,
          ),
        },
      ],
    });
    expect(outcome).toEqual({
      kind: 'failed',
      cases: [{ name: 'signs in', message: 'refused [redacted] at login', named: true }],
    });
  });

  test('a case whose generated title holds a credential is selected exactly and returned named with its name scrubbed', async () => {
    const source = repository({});
    // Both titles redact to one name; `-t` selects both, the sibling is reported first, and only
    // the exact one is named and listed first.
    const sibling = { name: 'signs in as [redacted]', message: 'a sibling' };
    const outcome = await (
      await testRuns()
    ).run({
      source,
      selector: { kind: 'case', file: 'a.test.ts', title: `signs in as ${token}` },
      files: [
        {
          path: 'a.test.ts',
          content: lines(
            "import { test } from 'bun:test';",
            "const token = ['gh', 'p_'].join('') + 'a1B2'.repeat(9);",
            "test(`signs in as ${token}9`, () => { throw new Error('a sibling'); });",
            "test(`signs in as ${token}`, () => { throw new Error('refused'); });",
          ),
        },
      ],
    });
    expect(outcome).toEqual({
      kind: 'failed',
      cases: [{ name: 'signs in as [redacted]', message: 'refused', named: true }, sibling],
    });
    expect(JSON.stringify(outcome)).not.toContain(token);
  });

  test('an expect that only scrubbing introduces into a case message does not match', async () => {
    const source = repository({
      'a.test.ts': lines(
        "import { test } from 'bun:test';",
        `test('signs in', () => { throw new Error('refused ${token}'); });`,
      ),
    });
    const runs = await testRuns();
    const outcomes = await Promise.all(
      ['[redacted]', token].map((expected) =>
        runs.run({
          source,
          selector: { kind: 'case', file: 'a.test.ts', title: 'signs in' },
          expect: expected,
          files: [],
        }),
      ),
    );
    const failing = {
      name: 'signs in',
      message: 'refused [redacted]',
      named: true as const,
      matched: false,
    };
    // Neither text redaction adds nor text it removes is proof.
    expect(outcomes).toEqual([
      { kind: 'failed', cases: [failing] },
      { kind: 'failed', cases: [failing] },
    ]);
  });

  test('a run whose named case was skipped while a sibling passed is broken', async () => {
    const source = repository({});
    const outcome = await (
      await testRuns()
    ).run({
      source,
      selector: { kind: 'case', file: 'a.test.ts', title: 'adds' },
      files: [
        {
          path: 'a.test.ts',
          content: lines(
            "import { expect, test } from 'bun:test';",
            `${skipped}('adds', () => { expect(1 + 1).toBe(3); });`,
            "test('adds more', () => { expect(1).toBe(1); });",
          ),
        },
      ],
    });
    expect(outcome).toEqual({
      kind: 'broken',
      why: 'the case "adds" was skipped, so it did not run',
    });
  });

  test('a whole-file selector passes when its cases ran and none failed', async () => {
    const source = repository({
      'libs/a.test.ts': lines(
        "import { expect, test } from 'bun:test';",
        "test('holds', () => { expect(1).toBe(1); });",
        `${skipped}('waits', () => { expect(1).toBe(2); });`,
      ),
    });
    const outcome = await (
      await testRuns()
    ).run({ source, selector: { kind: 'file', file: 'libs/a.test.ts' }, files: [] });
    expect(outcome).toEqual({ kind: 'passed' });
  });

  test('a run checks the commit out from the repository root its source names', async () => {
    repository({});
    const other = repository({
      'b.test.ts': lines(
        "import { expect, test } from 'bun:test';",
        "test('is here', () => { expect(1).toBe(1); });",
      ),
    });
    const outcome = await (
      await testRuns()
    ).run({
      source: other,
      selector: { kind: 'case', file: 'b.test.ts', title: 'is here' },
      files: [],
    });
    expect(outcome).toEqual({ kind: 'passed' });
  });

  test('a run with no JUnit report is broken naming that', async () => {
    const source = repository({});
    // Bun names the run's own directory in its tail, so only the run itself can say what it was.
    // eslint-disable-next-line no-restricted-syntax -- the real runner, recorded, as the adapter's default
    const { runCommand } = await import('./leaf-commands.repository');
    const outputs: string[] = [];
    const recorded: typeof runCommand = async (...args) => {
      const run = await runCommand(...args);
      outputs.push(run.output);
      return run;
    };
    const outcome = await (
      await testRuns({ runCommand: recorded })
    ).run({ source, selector: { kind: 'file', file: 'missing.test.ts' }, files: [] });
    const [output] = outputs;
    expect(outputs).toHaveLength(1);
    expect(outcome).toEqual({ kind: 'broken', why: `it wrote no test report: ${String(output)}` });
  });

  test('a run over the time limit is broken naming the limit', async () => {
    const source = repository({});
    const outcome = await (
      await testRuns({ timeLimit: 1000 })
    ).run({
      source,
      selector: { kind: 'case', file: 'a.test.ts', title: 'waits' },
      files: [
        {
          path: 'a.test.ts',
          content: lines(
            "import { test } from 'bun:test';",
            "test('waits', async () => { await Bun.sleep(20_000); }, 30_000);",
          ),
        },
      ],
    });
    expect(outcome).toEqual({ kind: 'broken', why: 'it was killed at the time limit of 1 s' });
  });

  test('newTestFiles refuses a path present at the commit or not a test file', async () => {
    const source = repository({ 'held.test.ts': '', 'libs/a.ts': '' });
    const files = await (
      await testRuns()
    ).newTestFiles(source, ['held.test.ts', 'libs/a.ts', 'libs/new.test.ts', '../out.test.ts']);
    expect(files).toEqual({
      problems: [
        `held.test.ts is already at ${source.commit}`,
        'libs/a.ts is not a test file',
        '../out.test.ts is not a path inside the repository',
      ],
      accepted: [{ sent: 'libs/new.test.ts', path: 'libs/new.test.ts' }],
    });
  });

  test('a doubled slash cannot pass a tracked test as new, an accepted one comes back with its normalized path, and a run selects and overlays it there', async () => {
    const source = repository({
      'libs/held.test.ts': lines(
        "import { test } from 'bun:test';",
        "test('holds', () => { throw new Error('the tracked file ran'); });",
      ),
    });
    const runs = await testRuns();
    expect(
      await runs.newTestFiles(source, [
        'libs//held.test.ts',
        './libs/x/../held.test.ts',
        'libs//new.test.ts',
        'libs/new.test.ts',
        'libs/../../out.test.ts',
      ]),
    ).toEqual({
      problems: [
        `libs//held.test.ts (libs/held.test.ts) is already at ${source.commit}`,
        './libs/x/../held.test.ts (libs/held.test.ts) names the same file as libs//held.test.ts',
        'libs/new.test.ts names the same file as libs//new.test.ts',
        'libs/../../out.test.ts (../out.test.ts) is not a path inside the repository',
      ],
      accepted: [{ sent: 'libs//new.test.ts', path: 'libs/new.test.ts' }],
    });
    const content = lines(
      "import { test } from 'bun:test';",
      "test('adds', () => { throw new Error('the overlay ran'); });",
    );
    const overlaid = await runs.run({
      source,
      selector: { kind: 'case', file: 'libs//new.test.ts', title: 'adds' },
      files: [{ path: 'libs//new.test.ts', content }],
    });
    expect(overlaid).toEqual({
      kind: 'failed',
      cases: [{ name: 'adds', message: 'the overlay ran', named: true }],
    });
    const twice = await runs.run({
      source,
      selector: { kind: 'file', file: 'libs/held.test.ts' },
      files: [
        { path: 'libs//held.test.ts', content },
        { path: 'libs/held.test.ts', content },
      ],
    });
    expect(twice).toEqual({
      kind: 'broken',
      why: 'libs/held.test.ts names the same file as libs//held.test.ts',
    });
  });

  test('a title that two cases carry exactly is broken naming the title and its count', async () => {
    const source = repository({
      'a.test.ts': lines(
        "import { describe, expect, test } from 'bun:test';",
        "describe('sums', () => { test('adds', () => { expect(1).toBe(2); }); });",
        "describe('products', () => { test('adds', () => { expect(1).toBe(1); }); });",
      ),
    });
    const outcome = await (
      await testRuns()
    ).run({ source, selector: { kind: 'case', file: 'a.test.ts', title: 'adds' }, files: [] });
    expect(outcome).toEqual({
      kind: 'broken',
      why: '2 cases in a.test.ts carry the title "adds", so it names no single case',
    });
  });

  test('a named case that held while a sibling its title selected failed returns the sibling unnamed', async () => {
    const source = repository({
      'a.test.ts': lines(
        "import { expect, test } from 'bun:test';",
        "test('holds', () => { expect(1).toBe(1); });",
        "test('holds not', () => { throw new Error('a sibling'); });",
      ),
    });
    const outcome = await (
      await testRuns()
    ).run({ source, selector: { kind: 'case', file: 'a.test.ts', title: 'holds' }, files: [] });
    expect(outcome).toEqual({
      kind: 'failed',
      cases: [{ name: 'holds not', message: 'a sibling' }],
    });
  });

  test('a file that does not load is broken, naming why, though the run failed', async () => {
    const source = repository({
      'a.test.ts': lines(
        "import { expect, test } from 'bun:test';",
        "import { helper } from './helper';",
        "test('adds', () => { expect(helper(1, 1)).toBe(3); });",
      ),
    });
    const outcome = await (
      await testRuns()
    ).run({ source, selector: { kind: 'case', file: 'a.test.ts', title: 'adds' }, files: [] });
    expect(outcome).toMatchObject({ kind: 'broken' });
    const why = 'why' in outcome ? outcome.why : '';
    // Bun 1.4.5, which CI pins, writes no report for it; a later Bun reports an unhandled error.
    expect(
      why.startsWith('it wrote no test report: ') || why.includes("Cannot find module './helper'"),
    ).toBe(true);
  });

  test('a run replays the snapshot over its commit and runs the test on its files', async () => {
    const source = repository({ 'sum.ts': 'export const sum = (): number => 2;\n' });
    writeFileSync(join(source.root, 'sum.ts'), 'export const sum = (): number => 3;\n');
    const outcome = await (
      await testRuns()
    ).run({
      source: withSnapshot(source),
      selector: { kind: 'case', file: 'sum.test.ts', title: 'sums to three' },
      files: [
        {
          path: 'sum.test.ts',
          content: lines(
            "import { expect, test } from 'bun:test';",
            "import { sum } from './sum';",
            "test('sums to three', () => { expect(sum()).toBe(3); });",
          ),
        },
      ],
    });
    expect(outcome).toEqual({ kind: 'passed' });
  });

  test("a run whose source names the second review's ref replays and runs after the first review's ref is released", async () => {
    const source = repository({ 'sum.ts': 'export const sum = (): number => 2;\n' });
    writeFileSync(join(source.root, 'sum.ts'), 'export const sum = (): number => 3;\n');
    const first = withSnapshot(source, 'run-1');
    const second = withSnapshot(source, 'run-2');
    expect(second.snapshot.digest).toBe(first.snapshot.digest);
    workingTreeDigest.release(source.root, first.snapshot.ref, first.snapshotCommit);
    const outcome = await (
      await testRuns()
    ).run({
      source: { root: source.root, commit: source.commit, snapshot: second.snapshot },
      selector: { kind: 'case', file: 'sum.test.ts', title: 'sums to three' },
      files: [
        {
          path: 'sum.test.ts',
          content: lines(
            "import { expect, test } from 'bun:test';",
            "import { sum } from './sum';",
            "test('sums to three', () => { expect(sum()).toBe(3); });",
          ),
        },
      ],
    });
    expect(outcome).toEqual({ kind: 'passed' });
  });

  test('a run refuses when the replayed digest differs from the pinned snapshot', async () => {
    const source = repository({
      'a.test.ts': lines("import { test } from 'bun:test';", "test('holds', () => {});"),
    });
    // An unstaged deletion is in the digest, yet no Git tree holds it.
    rmSync(join(source.root, 'README.md'));
    const run = (await testRuns()).run({
      source: withSnapshot(source),
      selector: { kind: 'case', file: 'a.test.ts', title: 'holds' },
      files: [],
    });
    await rejects(run, {
      message: /^the replayed snapshot reads as [a-f0-9]{64}, not [a-f0-9]{64}: /u,
    });
  });

  test('newTestFiles refuses a path present in the snapshot tree', async () => {
    const source = repository({});
    writeFileSync(join(source.root, 'held.test.ts'), 'uncommitted\n');
    const outcome = await (
      await testRuns()
    ).newTestFiles(withSnapshot(source), ['held.test.ts', 'new.test.ts']);
    expect(outcome).toEqual({
      problems: ['held.test.ts is already in the reviewed working tree'],
      accepted: [{ sent: 'new.test.ts', path: 'new.test.ts' }],
    });
  });

  test('a title that is a describe title or part of a case title names no case', async () => {
    const source = repository({
      'a.test.ts': lines(
        "import { describe, expect, test } from 'bun:test';",
        "describe('sums', () => { test('adds twice', () => { expect(1).toBe(1); }); });",
      ),
    });
    const runs = await testRuns();
    const outcomes = await Promise.all(
      ['sums', 'adds'].map((title) =>
        runs.run({ source, selector: { kind: 'case', file: 'a.test.ts', title }, files: [] }),
      ),
    );
    expect(outcomes).toEqual([
      { kind: 'broken', why: 'no case named "sums" is in a.test.ts' },
      { kind: 'broken', why: 'no case named "adds" is in a.test.ts' },
    ]);
  });

  test("differences ignore the snapshot's edits and report a further edit to the same file", async () => {
    const source = repository({ 'sum.ts': 'export const sum = (): number => 2;\n' });
    writeFileSync(join(source.root, 'sum.ts'), 'export const sum = (): number => 3;\n');
    const reviewed = withSnapshot(source);
    expect(await differencesAfter(reviewed, () => undefined)).toEqual([]);
    const edited = await differencesAfter(reviewed, (directory) => {
      writeFileSync(join(directory, 'sum.ts'), 'export const sum = (): number => 4;\n');
    });
    expect(edited).toEqual([
      { kind: 'changed', path: 'sum.ts', contentChanged: true, modeChanged: false },
    ]);
  });

  test('differences report an untracked file and a mode change', async () => {
    const source = repository({});
    const differences = await differencesAfter(source, (directory) => {
      chmodSync(join(directory, 'README.md'), 0o755);
      writeFileSync(join(directory, 'new.ts'), 'export {};\n');
    });
    expect(differences).toEqual([
      { kind: 'changed', path: 'README.md', contentChanged: false, modeChanged: true },
      { kind: 'added', path: 'new.ts', mode: '100644', content: base64('export {};\n') },
    ]);
  });

  test('differences leave out ignored files and the dependency link, report a deletion, and report a nested repository as added with its commit', async () => {
    const source = repository({ '.gitignore': 'node_modules/\n*.log\n', 'bun.lock': '{}\n' });
    mkdirSync(join(source.root, 'node_modules', 'left-pad'), { recursive: true });
    writeFileSync(join(source.root, 'node_modules', 'left-pad', 'index.js'), '');
    let inner = '';
    const differences = await differencesAfter(source, (directory) => {
      // The fixture holds only when the adapter linked the source's dependencies.
      expect(lstatSync(join(directory, 'node_modules')).isSymbolicLink()).toBe(true);
      writeFileSync(join(directory, 'debug.log'), 'ignored\n');
      rmSync(join(directory, 'README.md'));
      const nested = join(directory, 'vendor', 'inner');
      mkdirSync(nested, { recursive: true });
      git(nested, ['init', '-q', '-b', 'main']);
      writeFileSync(join(nested, 'inner.ts'), 'export {};\n');
      git(nested, ['add', '.']);
      git(nested, ['commit', '-q', '-m', 'inner']);
      inner = git(nested, ['rev-parse', 'HEAD']);
    });
    expect(differences).toEqual([
      { kind: 'deleted', path: 'README.md' },
      { kind: 'added', path: 'vendor/inner', mode: '160000', content: inner },
    ]);
  });

  test('differences leave out the dependency link when .gitignore names it without a slash', async () => {
    const source = repository({ '.gitignore': 'node_modules\n', 'bun.lock': '{}\n' });
    mkdirSync(join(source.root, 'node_modules', 'left-pad'), { recursive: true });
    writeFileSync(join(source.root, 'node_modules', 'left-pad', 'index.js'), '');
    const differences = await differencesAfter(source, (directory) => {
      expect(lstatSync(join(directory, 'node_modules')).isSymbolicLink()).toBe(true);
      writeFileSync(join(directory, 'new.ts'), 'export {};\n');
    });
    expect(differences).toEqual([
      { kind: 'added', path: 'new.ts', mode: '100644', content: base64('export {};\n') },
    ]);
  });

  test("differences return an added file's exact bytes, a leading byte-order mark and invalid UTF-8 included", async () => {
    const source = repository({});
    const contents = {
      'plain.txt': [0x61],
      'marked.txt': [0xef, 0xbb, 0xbf, 0x61],
      'ff.txt': [0xff, 0x61],
      'fe.txt': [0xfe, 0x61],
    };
    const differences = await differencesAfter(source, (directory) => {
      for (const [path, bytes] of Object.entries(contents)) {
        writeFileSync(join(directory, path), Buffer.from(bytes));
      }
      symlinkSync('plain.txt', join(directory, 'link.txt'));
    });
    expect(differences).toEqual([
      { kind: 'added', path: 'fe.txt', mode: '100644', content: base64(contents['fe.txt']) },
      { kind: 'added', path: 'ff.txt', mode: '100644', content: base64(contents['ff.txt']) },
      { kind: 'added', path: 'link.txt', mode: '120000', content: base64('plain.txt') },
      {
        kind: 'added',
        path: 'marked.txt',
        mode: '100644',
        content: base64(contents['marked.txt']),
      },
      { kind: 'added', path: 'plain.txt', mode: '100644', content: base64(contents['plain.txt']) },
    ]);
  });

  test('differences read paths as bytes, keep a leading byte-order mark and mark a path that is not valid UTF-8 as unrepresentable', async () => {
    const source = repository({});
    const name = [...Buffer.from('a.test.ts')];
    const differences = await differencesAfter(source, (directory) => {
      for (const prefix of [[], [0xef, 0xbb, 0xbf], [0xff], [0xfe], [0x5c, 0xff]]) {
        writeNamed(directory, [...prefix, ...name], 'x');
      }
    });
    const added = { kind: 'added' as const, mode: '100644', content: base64('x') };
    expect(differences).toEqual([
      { ...added, path: '\\x5C\\xFFa.test.ts', unrepresentable: true },
      { ...added, path: 'a.test.ts' },
      { ...added, path: '\uFEFFa.test.ts' },
      { ...added, path: '\\xFEa.test.ts', unrepresentable: true },
      { ...added, path: '\\xFFa.test.ts', unrepresentable: true },
    ]);
  });
});

test('[p20] a whole-file expectation needs one runnable case of that exact name', async () => {
  const source = repository({});
  const runs = await testRuns();
  const run = (content: string) =>
    runs.run({
      source,
      selector: { kind: 'file', file: 'a.test.ts' },
      expectedCase: 'adds',
      expect: 'missing',
      files: [
        {
          path: 'a.test.ts',
          content: lines(
            "import {test} from 'bun:test';",
            content,
            "test('other', () => { throw new Error('missing'); });",
          ),
        },
      ],
    });
  for (const content of [
    '',
    "test('adds', () => {}); test('adds', () => {});",
    `${skipped}('adds', () => {});`,
  ]) {
    expect(await run(content)).toMatchObject({ kind: 'broken' });
  }
  expect(await run("test('adds', () => { throw new Error('different'); });")).toMatchObject({
    kind: 'failed',
    cases: [
      { name: 'adds', named: true, matched: false },
      { name: 'other', matched: false },
    ],
  });
});
