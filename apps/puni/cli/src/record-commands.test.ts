import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { formatScalar } from '@puni-monorepo/shared-checkout';
import { firstStatuses } from '@puni-monorepo/shared-records';
import { removeScratchDirectoriesAfterEach, runGit } from '@puni-monorepo/shared-testing';
import { makeStateRepository } from './repository.test-host';
import { type InProcessPuni, openInProcessPuni } from './in-process.test-host';

const scratchDirectories = removeScratchDirectoriesAfterEach();

let puni: InProcessPuni;

beforeAll(() => {
  puni = openInProcessPuni();
});

afterAll(async () => {
  await puni.close();
});

function runPuni(args: readonly string[], cwd: string) {
  return puni.run(args, cwd);
}

const options = ['--title', 'First note', '--topics', 'ops,k3s', '--summary', 'Start small.'];

describe.each([
  ['navigator research add', 'nav/research', 'research', '# First note\n'],
  [
    'dash run log',
    'bur/assessments',
    'assessment',
    '# First note\n\n## Command\n\n## Outcome\n\n## Evidence\n',
  ],
  [
    'burokrat adr add',
    'bur/adr',
    'adr',
    '# First note\n\n## Decision\n\n## Why\n\n## Options rejected\n',
  ],
] as const)('%s in process, demo beside demo-records', (line, directory, kind, body) => {
  let state = '';
  let records = '';

  beforeEach(() => {
    state = makeStateRepository(scratchDirectories);
    runGit(state, ['add', '-A']);
    runGit(state, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'state']);
    records = join(dirname(state), 'demo-records');
    mkdirSync(records);
    writeFileSync(join(records, 'AGENTS.md'), '---\npuni-doc-type: agents\n---\n\n# records\n');
    symlinkSync('AGENTS.md', join(records, 'CLAUDE.md'));
    runGit(records, ['init', '-q']);
  });

  test(`files a record of kind ${kind} that check --repo system-records passes, and refuses to overwrite it`, async () => {
    const today = new Date().toISOString().slice(0, 10);
    const status = firstStatuses[kind];
    const path = `${directory}/${status}/${today}-first-note.md`;
    const add = [...line.split(' '), ...options];
    expect(await runPuni(add, state)).toEqual({ code: 0, stdout: `${path}\n`, stderr: '' });
    const head = Bun.spawnSync(['git', 'rev-parse', '--short', 'HEAD'], { cwd: state });
    const filed = readFileSync(join(records, path), 'utf8');
    const at = /^created-at: (.+)$/mu.exec(filed)?.[1] ?? '';
    const by = /^created-by: (.+)$/mu.exec(filed)?.[1] ?? '';
    expect(at).toStartWith(today);
    expect(filed).toBe(
      `---\npuni-doc-type: record\nkind: ${kind}\ntitle: First note\nstatus: ${status}\nprev-status: none\nstatus-changed-at: ${at}\nstatus-changed-by: ${by}\ncreated-at: ${at}\ncreated-by: ${by}\nupdated-at: ${at}\nupdated-by: ${by}\ncommit: ${formatScalar(head.stdout.toString().trim())}\ntopics: ops, k3s\nsummary: Start small.\n---\n\n${body}`,
    );
    expect(await runPuni(['burokrat', 'check', '--repo', 'system-records'], state)).toEqual({
      code: 0,
      stdout: 'ok: system-records, 16 rules, no findings.\n',
      stderr: '',
    });
    expect(await runPuni(add, state)).toEqual({
      code: 2,
      stdout: '',
      stderr: `error: ${path} already exists in the records repository; a record is never overwritten, so give another title or wait a day\n`,
    });
  });

  test('bad topics are refused in one line, exit 2', async () => {
    const add = [
      ...line.split(' '),
      ...options.slice(0, 2),
      '--topics',
      'Ops',
      ...options.slice(4),
    ];
    const run = await runPuni(add, state);
    expect([run.code, run.stdout]).toEqual([2, '']);
    expect(run.stderr).toStartWith('error: topics has invalid entries ["Ops"]; ');
  });
});

describe('navigator plan add --supersedes in process, demo beside demo-records', () => {
  test('a second plan supersedes the first, check --repo system-records passes, a third is refused, and two merge', async () => {
    const state = makeStateRepository(scratchDirectories);
    runGit(state, ['add', '-A']);
    runGit(state, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'state']);
    const records = join(dirname(state), 'demo-records');
    mkdirSync(records);
    writeFileSync(join(records, 'AGENTS.md'), '---\npuni-doc-type: agents\n---\n\n# records\n');
    symlinkSync('AGENTS.md', join(records, 'CLAUDE.md'));
    runGit(records, ['init', '-q']);
    const today = new Date().toISOString().slice(0, 10);
    const first = `nav/plans/${today}-first-note.md`;
    const second = `nav/plans/${today}-second-note.md`;
    const add = (title: string, supersedes: string) => [
      ...['navigator', 'plan', 'add', '--title', title, ...options.slice(2)],
      ...['--supersedes', supersedes],
    ];

    expect((await runPuni(['navigator', 'plan', 'add', ...options], state)).code).toBe(0);
    const placeOf = (name: string) => name.replace('nav/plans/', 'nav/plans/010-draft/');
    expect(await runPuni(add('Second note', first), state)).toEqual({
      code: 0,
      stdout: `${placeOf(second)}\n`,
      stderr: '',
    });
    expect(readFileSync(join(records, placeOf(second)), 'utf8')).toContain(
      `\nsupersedes: ${first}\n---\n`,
    );
    expect(readFileSync(join(records, placeOf(first)), 'utf8')).toContain(
      `\nsuperseded-by: ${second}\n---\n`,
    );
    expect(await runPuni(['burokrat', 'check', '--repo', 'system-records'], state)).toEqual({
      code: 0,
      stdout: 'ok: system-records, 16 rules, no findings.\n',
      stderr: '',
    });
    const list = ['burokrat', 'record', 'list', '--kind', 'plan', '--current', '--json'];
    const drafts = await runPuni(list, state);
    expect([drafts.code, drafts.stderr, JSON.parse(drafts.stdout)]).toEqual([0, '', []]);
    const confirm = ['burokrat', 'record', 'status', placeOf(second), '020-confirmed'];
    expect((await runPuni(confirm, state)).code).toBe(0);
    const current = await runPuni(list, state);
    expect([current.code, current.stderr]).toEqual([0, '']);
    expect(JSON.parse(current.stdout)).toMatchObject([
      { title: 'Second note', date: today, ref: { path: second } },
    ]);
    expect(await runPuni(add('Third note', first), state)).toEqual({
      code: 2,
      stdout: '',
      stderr: `error: supersedes ${first} is already superseded by ${second}\n`,
    });

    const third = `nav/plans/${today}-third-note.md`;
    expect((await runPuni(add('Third note', second), state)).code).toBe(0);
    const merge = add('Merged note', `${third},nav/plans/${today}-fourth-note.md`);
    const fourth = ['navigator', 'plan', 'add', '--title', 'Fourth note', ...options.slice(2)];
    expect((await runPuni(fourth, state)).code).toBe(0);
    const pin = join(state, 'puni.json');
    const pinned = readFileSync(pin, 'utf8');
    writeFileSync(pin, pinned.replace('"rules":9', '"rules":5'));
    const refused = await runPuni(merge, state);
    expect(refused.code).toBe(2);
    expect(refused.stderr).toEndWith('puni.json pins 5\n');
    writeFileSync(pin, pinned);
    expect(await runPuni(merge, state)).toEqual({
      code: 0,
      stdout: `nav/plans/010-draft/${today}-merged-note.md\n`,
      stderr: '',
    });
  });
});
