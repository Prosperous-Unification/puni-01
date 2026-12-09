import { beforeEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { formatScalar } from '@puni-monorepo/shared-checkout';
import { removeScratchDirectoriesAfterEach, runGit } from '@puni-monorepo/shared-testing';
import { makeStateRepository } from './repository.test-host';

const scratchDirectories = removeScratchDirectoriesAfterEach();

const entrypoint = new URL('./entrypoint.ts', import.meta.url).pathname;

function runPuni(
  args: readonly string[],
  cwd: string,
  named: Readonly<Record<string, string>> = {},
) {
  const child = Bun.spawnSync([process.execPath, entrypoint, ...args], {
    cwd,
    env: { ...process.env, CLAUDECODE: '0', AGENT: '0', ...named },
  });
  return { code: child.exitCode, stdout: child.stdout.toString(), stderr: child.stderr.toString() };
}

describe('[p20] navigator plan add through the entrypoint, demo beside demo-records', () => {
  let state = '';
  let records = '';

  beforeEach(() => {
    state = makeStateRepository(scratchDirectories);
    runGit(state, ['add', '-A']);
    runGit(state, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'state']);
    records = join(dirname(state), 'demo-records');
    mkdirSync(records);
    writeFileSync(
      join(records, 'AGENTS.md'),
      '---\npuni-doc-type: agents\n---\n\n# records\n\nIdeas lie in `ideas/`.\n',
    );
    symlinkSync('AGENTS.md', join(records, 'CLAUDE.md'));
    runGit(records, ['init', '-q']);
    writeFileSync(join(state, 'body.md'), '# First plan\n\nStart with one node.\n');
  });

  const add = [
    'navigator',
    'plan',
    'add',
    '--title',
    'First plan',
    '--topics',
    'ops,k3s',
    '--summary',
    'Start the cluster on one node.',
  ];

  function expectMissingPlanData(path: string): void {
    const checked = runPuni(['burokrat', 'check', '--repo', 'system-records'], state);
    expect([checked.code, checked.stderr]).toEqual([1, '']);
    expect(checked.stdout).toStartWith(`records.plan ${path}: has no form-2 plan data;`);
    expect(checked.stdout).toMatch(
      /\nfail: system-records, \d+ rules, 1 finding\.\nbreaks fail-loudly [^\n]+: records\.plan\n$/u,
    );
  }

  test('files a plan, refuses to overwrite it, and reports its missing form-2 data', () => {
    const today = new Date().toISOString().slice(0, 10);
    const path = `nav/plans/010-draft/${today}-first-plan.md`;
    const named = { PUNI_HOST_ID: 'box', PUNI_ACTOR: 'ann', PUNI_HARNESS: 'claude-code' };
    const by = 'h_box/u_ann/w_none/h_claude-code/m_model-5/e_high';
    expect(
      runPuni([...add, '--body-file', 'body.md'], state, {
        ...named,
        PUNI_MODEL: 'model/5',
        PUNI_EFFORT: 'high',
      }),
    ).toEqual({
      code: 0,
      stdout: `${path}\n`,
      stderr: '',
    });
    const head = Bun.spawnSync(['git', 'rev-parse', '--short', 'HEAD'], { cwd: state });
    const filed = readFileSync(join(records, path), 'utf8');
    const at = /^created-at: (.+)$/mu.exec(filed)?.[1] ?? '';
    expect(at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/u);
    expect(filed).toBe(
      [
        '---',
        'puni-doc-type: record',
        'kind: plan',
        'title: First plan',
        'status: 010-draft',
        'prev-status: none',
        `status-changed-at: ${at}`,
        `status-changed-by: ${by}`,
        `created-at: ${at}`,
        `created-by: ${by}`,
        `updated-at: ${at}`,
        `updated-by: ${by}`,
        `commit: ${formatScalar(head.stdout.toString().trim())}`,
        'topics: ops, k3s',
        'summary: Start the cluster on one node.',
        '---',
        '',
        '# First plan',
        '',
        'Start with one node.',
        '',
      ].join('\n'),
    );
    expectMissingPlanData(path);
    const again = runPuni(add, state);
    expect([again.code, again.stdout]).toEqual([2, '']);
    expect(again.stderr).toBe(
      `error: ${path} already exists in the records repository; a record is never overwritten, so give another title or wait a day\n`,
    );
  });

  test('moves a plan to another status, its name and body kept, and quotes what YAML would not read', () => {
    const today = new Date().toISOString().slice(0, 10);
    const base = `${today}-points-one-and-two.md`;
    const titled = add.map((part) => (part === 'First plan' ? 'Points: one and two' : part));
    expect(runPuni([...titled, '--body-file', 'body.md'], state).code).toBe(0);
    const draft = readFileSync(join(records, 'nav/plans/010-draft', base), 'utf8');
    expect(draft).toContain('\ntitle: "Points: one and two"\n');
    const move = (plan: string, status: string) =>
      runPuni(['burokrat', 'record', 'status', plan, status], state, {
        PUNI_HOST_ID: 'other',
        PUNI_ACTOR: 'bob',
      });
    expect(move(`nav/plans/${base}`, '020-confirmed')).toEqual({
      code: 0,
      stdout: `nav/plans/010-draft/${base} -> nav/plans/020-confirmed/${base}\n`,
      stderr: '',
    });
    expect(existsSync(join(records, 'nav/plans/010-draft', base))).toBe(false);
    const moved = readFileSync(join(records, 'nav/plans/020-confirmed', base), 'utf8');
    expect(moved).toContain('\nstatus: 020-confirmed\nprev-status: 010-draft\n');
    expect(moved).toContain('\nstatus-changed-by: h_other/u_bob/w_none/h_none/m_none/e_none\n');
    expect(moved).toContain('\nupdated-by: h_other/u_bob/w_none/h_none/m_none/e_none\n');
    expect(/^created-.*$/gmu.exec(moved)).toEqual(/^created-.*$/gmu.exec(draft));
    expect(moved.split('---\n').slice(2)).toEqual(draft.split('---\n').slice(2));
    expectMissingPlanData(`nav/plans/020-confirmed/${base}`);
    const again = move(`nav/plans/020-confirmed/${base}`, '020-confirmed');
    expect([again.code, again.stderr]).toEqual([
      2,
      `error: nav/plans/020-confirmed/${base} is 020-confirmed already\n`,
    ]);
    const gone = move('nav/plans/none.md', '010-draft');
    expect([gone.code, gone.stderr]).toEqual([2, 'error: nav/plans/none.md is no record\n']);
  });

  test('a missing option is a usage refusal, exit 2', () => {
    const run = runPuni(add.slice(0, -2), state);
    expect([run.code, run.stdout]).toEqual([2, '']);
    expect(run.stderr).toMatch(/^error: [^\n]*--summary[^\n]*\n$/u);
  });
});
