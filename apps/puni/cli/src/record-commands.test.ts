import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { formatScalar } from '@puni-monorepo/shared-checkout';
import { firstStatuses, type PuniPlanForm2 } from '@puni-monorepo/shared-records';
import { removeScratchDirectoriesAfterEach, runGit, testEnv } from '@puni-monorepo/shared-testing';
import { sha256 } from '@puni-monorepo/shared-workflow';
import { openPuniSdk } from './composition';
import { makeStateRepository } from './repository.test-host';
import { type PuniTestInProcessCli, openInProcessPuni } from './in-process.test-host';
import { latestRulesVersion } from '@puni-monorepo/burokrat-check';

const scratchDirectories = removeScratchDirectoriesAfterEach();

let puni: PuniTestInProcessCli;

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

function makeFilingPair() {
  const state = makeStateRepository(scratchDirectories);
  runGit(state, ['add', '-A']);
  runGit(state, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'state']);
  const records = join(dirname(state), 'demo-records');
  mkdirSync(records);
  writeFileSync(
    join(records, 'AGENTS.md'),
    '---\npuni-doc-type: agents\n---\n\n# records\n\nIdeas lie in `ideas/`.\n',
  );
  symlinkSync('AGENTS.md', join(records, 'CLAUDE.md'));
  runGit(records, ['init', '-q']);
  return { state, records };
}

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
] as const)('[p10] %s in process, demo beside demo-records', (line, directory, kind, body) => {
  let state = '';
  let records = '';

  beforeEach(() => {
    ({ state, records } = makeFilingPair());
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
      stdout: 'ok: system-records, 21 rules, no findings.\n',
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

test('[p20] research can be filed from either a Markdown file or database data', async () => {
  const { state, records } = makeFilingPair();
  const sdk = openPuniSdk();
  const notes = new Database(':memory:');
  try {
    notes.run('CREATE TABLE notes (body TEXT NOT NULL)');
    const fromDatabase = '# Database note\n\nEvidence from a database row.\n';
    notes.run('INSERT INTO notes (body) VALUES (?)', [fromDatabase]);
    const note = notes.query<{ body: string }, []>('SELECT body FROM notes').get();
    if (note === null) throw new Error('the database fixture lacks its note');

    const fromFile = '# File note\n\nEvidence from a Markdown file.\n';
    writeFileSync(join(state, 'note.md'), fromFile);
    const env = testEnv(state);
    const metadata = { topics: 'research', summary: 'Evidence from a source.' };
    const file = await sdk.puni.navigator.research.add({
      input: { ...metadata, title: 'File note', bodyFile: 'note.md' },
      env,
    });
    const database = await sdk.puni.navigator.research.add({
      input: { ...metadata, title: 'Database note', body: note.body },
      env,
    });
    expect(readFileSync(join(records, file.output.path), 'utf8')).toEndWith(fromFile);
    expect(readFileSync(join(records, database.output.path), 'utf8')).toEndWith(fromDatabase);
    expect((await runPuni(['burokrat', 'check', '--repo', 'system-records'], state)).code).toBe(0);
  } finally {
    notes.close();
    await sdk.close();
  }
});

describe('[p20] navigator idea add in process, demo beside demo-records', () => {
  test('an idea is refused until it says what it is, why not now and when it is a go', async () => {
    const { state, records } = makeFilingPair();
    const today = new Date().toISOString().slice(0, 10);
    const path = `nav/ideas/${firstStatuses.idea}/${today}-first-note.md`;

    const due = [
      '--asked',
      'Keep it until nodes are rebuilt weekly.',
      '--due',
      '2031-07-01',
      '--condition',
      'Nodes are rebuilt weekly.',
    ];
    expect(await runPuni(['navigator', 'idea', 'add', ...options, ...due], state)).toEqual({
      code: 2,
      stdout: '',
      stderr:
        'error: body has an empty "## Idea" section; has an empty "## Why not now" section; write each section, pass the body with --body-file, and name --asked, --due and --condition\n',
    });
    expect(existsSync(join(records, path))).toBe(false);

    const body = join(state, 'idea.md');
    writeFileSync(
      body,
      '# First note\n\n## Idea\n\nOne.\n\n## Why not now\n\nTwo.\n\n## When it is a go\n',
    );
    expect(
      await runPuni(['navigator', 'idea', 'add', ...options, ...due, '--body-file', body], state),
    ).toEqual({ code: 0, stdout: `${path}\n`, stderr: '' });
    expect(await runPuni(['navigator', 'idea', 'due', '--on', '2031-07-01'], state)).toEqual({
      code: 0,
      stdout: `2031-07-01 ${path} First note\n  asked: Keep it until nodes are rebuilt weekly.\n  c1: Nodes are rebuilt weekly.\n`,
      stderr: '',
    });
    expect(await runPuni(['burokrat', 'check', '--repo', 'system-records'], state)).toEqual({
      code: 0,
      stdout: 'ok: system-records, 21 rules, no findings.\n',
      stderr: '',
    });
  });
});

describe('[p20] navigator plan add --supersedes in process, demo beside demo-records', () => {
  test('at rules version 14 a second prose plan supersedes the first, a third is refused, and two merge', async () => {
    const state = makeStateRepository(scratchDirectories);
    const pin = join(state, 'puni.json');
    const pinned = readFileSync(pin, 'utf8').replace(
      '"rules-version":' + String(latestRulesVersion),
      '"rules-version":14',
    );
    writeFileSync(pin, pinned);
    runGit(state, ['add', '-A']);
    runGit(state, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'state']);
    const records = join(dirname(state), 'demo-records');
    mkdirSync(records);
    writeFileSync(
      join(records, 'AGENTS.md'),
      '---\npuni-doc-type: agents\n---\n\n# records\n\nIdeas lie in `ideas/`.\n',
    );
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
      stdout:
        'ok: system-records, 19 rules, no findings.\nnewer: puni.json pins rules version 14; later rules versions add or change: records.agents-kinds, records.idea-due, records.plan, records.points; run puni burokrat repo upgrade\n',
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
    writeFileSync(pin, pinned.replace('"rules-version":14', '"rules-version":5'));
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

describe('[p20] burokrat record check in process, demo beside demo-records', () => {
  test('blocks a candidate whose plan of form 2 the form-2 checks reject, with the records.plan finding about it', async () => {
    const state = makeStateRepository(scratchDirectories);
    const records = join(dirname(state), 'demo-records');
    const remote = join(dirname(state), 'remote.git');
    mkdirSync(records);
    writeFileSync(
      join(records, 'AGENTS.md'),
      '---\npuni-doc-type: agents\n---\n\n# records\n\nIdeas lie in `ideas/`.\n',
    );
    symlinkSync('AGENTS.md', join(records, 'CLAUDE.md'));
    runGit(records, ['init', '-q', '-b', 'trunk']);
    for (const [key, value] of [
      ['user.name', 't'],
      ['user.email', 't@t'],
      ['commit.gpgSign', 'false'],
      ['core.hooksPath', '.git/hooks'],
    ] as const) {
      runGit(records, ['config', key, value]);
    }
    runGit(records, ['add', '-A']);
    runGit(records, ['commit', '-qm', 'records']);
    runGit(dirname(state), ['init', '-q', '--bare', '-b', 'trunk', remote]);
    runGit(records, ['remote', 'add', 'origin', remote]);
    runGit(records, ['push', '-q', 'origin', 'trunk']);
    expect(JSON.parse(readFileSync(join(state, 'puni.json'), 'utf8'))).toMatchObject({
      'rules-version': latestRulesVersion,
    });
    const at = '2031-04-05T06:07:08.000Z';
    const document: PuniPlanForm2 = {
      schema: 'puni.plan/7',
      revision: 1,
      run: {
        ...{ id: 'run-one', workflow: 'plan', definitionDigest: 'd'.repeat(64) },
        ...{ startedAt: at, endedAt: at },
      },
      replaces: [],
      reshaped: false,
      size: 'normal',
      settings: {},
      rounds: [],
      reviews: [],
      points: [],
      confidence: 100,
      outcome: 'rejected',
      calibration: { brier: { score: null, of: 0 }, recommended: { hits: 0, of: 0 } },
      plan: {
        record: { title: 'Tea', topics: 'tea', summary: 'Tea.' },
        ...{ goal: 'Tea.', steps: [{ code: 'build', title: 'Build' }], dispositions: [] },
        estimating: {
          method: 'pert',
          rounding: 'exact',
          depReach: 'whole-item',
          pertWeights: { optimistic: 1, realistic: 4, pessimistic: 1 },
        },
        workItems: [
          {
            ...{ number: '010', name: 'Brew', type: null, notes: '', evidence: ['shown'] },
            delivery: 'pr',
            ...{ dependsOn: [], priority: null, traces: [], estimates: [] },
            touches: ['libs/a'],
            tests: [{ name: 'libs/a/a.test.ts', proves: 'it brews' }],
            docs: ['wiki/a.md'],
          },
        ],
        scope: { includes: [], leavesOut: [] },
        design: {
          ...{ overview: 'A.', requirements: [], components: [] },
          ...{ interfaces: [], risks: [], leftOut: [] },
        },
        finalReview: { id: 'code-quality', version: '1' },
        mayMerge: false,
      },
    };

    const sdk = openPuniSdk();
    try {
      const env = testEnv(state);
      const repository = { root: records, remote: 'origin', branch: 'trunk' };
      const { output: candidate } = await sdk.puni.burokrat.record.file({
        input: {
          repository: { ...repository, destination: sha256(remote) },
          ...{ date: '2031-04-05', title: 'Tea', topics: 'tea', summary: 'Tea.' },
          ...{ commit: 'abc1234', body: '# Tea\n', document, predecessors: [] },
        },
        env,
      });
      const { output: verdict } = await sdk.puni.burokrat.record.check({ input: candidate, env });
      const { path } = candidate;
      if (path === undefined) throw new Error('the candidate names no path');
      expect(path).toStartWith('nav/plans/010-draft/');
      expect(path).toEndWith('-tea.md');
      expect({
        blocks: verdict.blocks.map(({ rule, path, message }) => ({ rule, path, message })),
        others: verdict.others,
      }).toEqual({
        blocks: [{ rule: 'records.plan', path, message: '010 has no estimate of build' }],
        others: [],
      });
    } finally {
      await sdk.close();
    }
  });
});

describe('[p10] burokrat record migrate in process, demo beside demo-records', () => {
  test("puni burokrat record migrate --kind plan --from puni.plan/7 --to puni.plan/8 rewrites a records checkout's version-7 plans and prints each path", async () => {
    const { state, records } = makeFilingPair();
    const at = '2031-04-05T06:07:08.000Z';
    const plan = {
      schema: 'puni.plan/7',
      revision: 1,
      run: {
        ...{ id: 'run-one', workflow: 'plan', definitionDigest: 'd'.repeat(64) },
        ...{ startedAt: at, endedAt: at },
      },
      ...{ replaces: [], reshaped: false, size: 'normal', settings: {}, rounds: [], reviews: [] },
      ...{ points: [], confidence: 100, outcome: 'abandoned', reason: 'No longer wanted.' },
      calibration: { brier: { score: null, of: 0 }, recommended: { hits: 0, of: 0 } },
    };
    const paths = ['2031-04-05-tea.md', '2031-04-06-coffee.md'].map(
      (name) => `nav/plans/040-completed/${name}`,
    );
    const textOf = (document: object) =>
      `---\npuni-doc-type: record\nkind: plan\ntitle: Tea\ndate: 2031-04-05\n---\n\n# Tea\n\n\`\`\`json puni-data\n${JSON.stringify(document, null, 2)}\n\`\`\`\n`;
    mkdirSync(join(records, 'nav/plans/040-completed'), { recursive: true });
    for (const path of paths) writeFileSync(join(records, path), textOf(plan));

    const migrate = ['burokrat', 'record', 'migrate', '--kind', 'plan'];
    const line = [...migrate, '--from', 'puni.plan/7', '--to', 'puni.plan/8'];
    expect(await runPuni(line, state)).toEqual({
      code: 0,
      stdout: paths.map((path) => `${path}\n`).join(''),
      stderr: '',
    });
    for (const path of paths) {
      expect(readFileSync(join(records, path), 'utf8')).toBe(
        textOf({ ...plan, schema: 'puni.plan/8' }),
      );
    }
    expect(await runPuni(line, state)).toEqual({ code: 0, stdout: 'no records\n', stderr: '' });
  });
});
