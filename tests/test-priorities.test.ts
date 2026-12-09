import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { smokeTests, testPriorities } from '@puni-monorepo/burokrat-check';
import { Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import { testPriorityRule } from '../eslint.config.js';

const root = new URL('../', import.meta.url).pathname;

/** The `puni/test-priority` findings on `text`, as `line: message`. */
function judgePriorities(text: string): string[] {
  const findings = new Linter().verify(
    text,
    [
      {
        files: ['**/*.ts'],
        languageOptions: { parser: tseslint.parser },
        plugins: { puni: { rules: { 'test-priority': testPriorityRule } } },
        rules: { 'puni/test-priority': 'error' },
      },
    ],
    'x.test.ts',
  );
  return findings.map((finding) => `${String(finding.line)}: ${finding.message}`);
}

/** The `gate:smoke` script of the root `package.json`. */
function readSmokeScript(): string {
  const manifest: unknown = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  const scripts =
    typeof manifest === 'object' && manifest !== null && 'scripts' in manifest
      ? manifest.scripts
      : undefined;
  const script =
    typeof scripts === 'object' && scripts !== null && 'gate:smoke' in scripts
      ? scripts['gate:smoke']
      : undefined;
  if (typeof script !== 'string') throw new Error('package.json has no script gate:smoke');
  return script;
}

describe('[p10] the test-priority lint rule', () => {
  test('accepts the tag of each level of testPriorities, and no other', () => {
    for (const { id } of testPriorities) {
      expect([id, judgePriorities(`test('[${id}] a', () => {});`)]).toEqual([id, []]);
    }
    expect(judgePriorities("test('[p40] a', () => {});")).toEqual([
      "1: a priority tag is the title's start, one of [p10] [p20] [p30]",
    ]);
  });

  test('a tag on the test, on a describe or through a title-passing function counts once', () => {
    const text = [
      "describe('[p10] a', () => { test('b', () => {}); });",
      "test.each([1])('[p20] c %s', () => {});",
      'function guard(backing: string, name: string, run: () => void) { test(name, run); }',
      "describe('d', () => { guard('shape', '[p30] e', () => {}); });",
      "describe(`${'f'}`, () => { test('[p10] g', () => {}); });",
    ].join('\n');
    expect(judgePriorities(text)).toEqual([]);
  });

  test('an untagged, twice-tagged, misplaced or computed priority is refused, naming its line', () => {
    const text = [
      "test('a', () => {});",
      "describe('[p10] b', () => { test('[p20] c', () => {}); });",
      "test('d [p10]', () => {});",
      "const title = 'e';",
      'test(title, () => {});',
    ].join('\n');
    expect(judgePriorities(text)).toEqual([
      "1: the test has no priority; start its or a describe's title with [p10], [p20] or [p30]; `puni burokrat priorities` says which",
      '2: it is under more than one priority',
      "3: a priority tag is the title's start, one of [p10] [p20] [p30]",
      '5: the test title is no string literal, so it carries no priority',
    ]);
  });
});

describe('[p10] the smoke tests', () => {
  test('one affected run filters by smoke membership and permits projects with zero matches', () => {
    expect(readSmokeScript()).toBe(
      'nx affected -t test --configuration=smoke --excludeTaskDependencies --args="--test-name-pattern=\'\\[smoke\\] \' --pass-with-no-tests"',
    );
  });

  test('CI runs gate:smoke on every push to a branch other than main', () => {
    const workflow: unknown = Bun.YAML.parse(
      readFileSync(join(root, '.github/workflows/ci.yml'), 'utf8'),
    );
    const jobs =
      typeof workflow === 'object' && workflow !== null && 'jobs' in workflow
        ? workflow.jobs
        : undefined;
    const job =
      typeof jobs === 'object' && jobs !== null && 'smoke' in jobs ? jobs.smoke : undefined;
    expect(job).toMatchObject({
      if: "github.event_name == 'push' && !github.event.deleted && startsWith(github.ref, 'refs/heads/') && github.ref != 'refs/heads/main'",
    });
    const jobSteps = typeof job === 'object' && job !== null && 'steps' in job ? job.steps : [];
    const steps: unknown[] = Array.isArray(jobSteps) ? jobSteps : [];
    const runs = steps.filter(
      (step: unknown) => typeof step === 'object' && step !== null && 'run' in step,
    );
    expect(runs).toMatchObject([
      { run: 'bun install --frozen-lockfile' },
      {
        env: {
          NX_BASE: '${{ github.event.before }}',
          NX_HEAD: '${{ github.event.after }}',
        },
        shell: 'bash',
      },
    ]);
    expect(runs[1]?.run).toContain(`${smokeTests.run} --stdin`);
  });
});
