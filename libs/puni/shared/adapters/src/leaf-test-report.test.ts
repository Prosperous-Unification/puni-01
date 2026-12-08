import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readTestReport } from './git-leaf-builds.repository';

const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

/** How Bun's run of the test `title` in `file`, written as `text`, ended, by its JUnit report. */
function runBun(files: Readonly<Record<string, string>>, file: string, title: string) {
  const directory = mkdtempSync(join(tmpdir(), 'puni-test-report-'));
  directories.push(directory);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(directory, name), text);
  const report = join(directory, 'report.xml');
  const run = Bun.spawnSync(
    ['bun', 'test', `./${file}`, '-t', title, '--reporter=junit', `--reporter-outfile=${report}`],
    { cwd: directory, stdout: 'pipe', stderr: 'pipe' },
  );
  const xml = existsSync(report) ? readFileSync(report, 'utf8') : undefined;
  return readTestReport(xml, run.exitCode === 0, run.stderr.toString());
}

const tests = [
  "import { expect, test } from 'bun:test';",
  "test('adds', () => { expect(1 + 1).toBe(3); });",
  "test('holds', () => { expect(1).toBe(1); });",
  '',
].join('\n');

describe('[p20] readTestReport, of what Bun reports', () => {
  test('a named test that ran and failed on its assertion failed', () => {
    expect(runBun({ 'a.test.ts': tests }, 'a.test.ts', 'adds')).toEqual({ kind: 'failed' });
  });

  test('a named test that ran and held passed', () => {
    expect(runBun({ 'a.test.ts': tests }, 'a.test.ts', 'holds')).toEqual({ kind: 'passed' });
  });

  test('a file that does not load is broken, naming why, though the run failed', () => {
    const missing = [
      "import { expect, test } from 'bun:test';",
      "import { helper } from './helper';",
      "test('adds', () => { expect(helper(1, 1)).toBe(3); });",
      '',
    ].join('\n');
    const run = runBun({ 'a.test.ts': missing }, 'a.test.ts', 'adds');
    expect(run).toMatchObject({ kind: 'broken' });
    expect('why' in run ? run.why : '').toContain("Cannot find module './helper'");
  });

  test('a name no test has is broken: nothing ran', () => {
    expect(runBun({ 'a.test.ts': tests }, 'a.test.ts', 'nothing')).toEqual({
      kind: 'broken',
      why: 'no test of that name ran',
    });
  });

  test('a run that wrote no report is broken', () => {
    expect(readTestReport(undefined, false, 'bun: not found')).toEqual({
      kind: 'broken',
      why: 'it wrote no test report: bun: not found',
    });
  });
});
