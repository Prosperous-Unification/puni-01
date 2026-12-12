import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const script = new URL('../scripts/workspace.ts', import.meta.url).pathname;

const parents: string[] = [];

afterEach(() => {
  for (const parent of parents.splice(0)) rmSync(parent, { recursive: true, force: true });
});

/** A state repository `demo` whose puni.json names demo-records, cloned beside it. */
function pair(): { readonly state: string; readonly records: string } {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), 'puni-records-hook-')));
  parents.push(parent);
  const state = join(parent, 'demo');
  const records = join(parent, 'demo-records');
  for (const root of [state, records]) {
    expect(Bun.spawnSync(['git', 'init', '-q', root]).exitCode).toBe(0);
  }
  const remote = { type: 'github', url: 'https://github.com/example/demo-records' };
  writeFileSync(
    join(state, 'puni.json'),
    JSON.stringify({ 'all-repos': [{ type: 'system-records', remote }] }),
  );
  return { state, records };
}

const install = (cwd: string, task = 'records-hook') =>
  Bun.spawnSync(['bun', script, task], { cwd, stdout: 'pipe', stderr: 'pipe' });

describe('[p30] bun run records:hook', () => {
  test("writes the records clone's pre-commit hook, which judges the staged records from the state repository", () => {
    const { state, records } = pair();
    expect(install(state).exitCode).toBe(0);
    const hook = join(records, '.git', 'hooks', 'pre-commit');
    expect(readFileSync(hook, 'utf8')).toContain(
      `cd '${state}' && exec bun apps/puni/cli/src/entrypoint.ts burokrat check --repo system-records --staged`,
    );
    expect(statSync(hook).mode & 0o111).not.toBe(0);
    expect(install(state).exitCode).toBe(0);
  });

  test('refuses to replace a pre-commit hook it did not write, naming it', () => {
    const { state, records } = pair();
    const hook = join(records, '.git', 'hooks', 'pre-commit');
    writeFileSync(hook, '#!/bin/sh\nexit 0\n');
    const run = install(state);
    expect(run.exitCode).not.toBe(0);
    expect(run.stderr.toString()).toContain(
      `${hook}: a pre-commit hook puni did not write is there`,
    );
    expect(readFileSync(hook, 'utf8')).toBe('#!/bin/sh\nexit 0\n');
  });

  test('the ensuring form installs it, and a clone without its records beside it goes on, naming why', () => {
    const { state, records } = pair();
    expect(install(state, 'records-hook-ensure').exitCode).toBe(0);
    expect(readFileSync(join(records, '.git', 'hooks', 'pre-commit'), 'utf8')).toContain(
      '--staged',
    );
    rmSync(records, { recursive: true });
    const run = install(state, 'records-hook-ensure');
    expect(run.exitCode).toBe(0);
    expect(run.stderr.toString()).toContain(`records:hook: not installed: ${records}: clone`);
  });
});
