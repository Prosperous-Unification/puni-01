import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  readlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { ideaRulesVersion, readRulesSection } from '@puni-monorepo/shared-checkout';
import type { PuniPlanForm2 } from '@puni-monorepo/shared-records';
import {
  removeScratchDirectoriesAfterEach,
  runGit,
  writeRepositoryFile,
} from '@puni-monorepo/shared-testing';
import cliPackage from '../package.json' with { type: 'json' };
import { type PuniTestInProcessCli, openInProcessPuni } from './in-process.test-host';
import { stampedRecord } from './stamped-record.test-host';
import { latestRulesVersion } from '@puni-monorepo/burokrat-check';

const scratchDirectories = removeScratchDirectoriesAfterEach();

const checkout = new URL('../../../../', import.meta.url).pathname;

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

describe('burokrat repo init in process, in an empty temporary directory', () => {
  let parent = '';
  let state = '';
  let records = '';

  beforeEach(() => {
    parent = scratchDirectories.createDirectory('puni-repo-init-');
    state = join(parent, 'shop');
    records = join(parent, 'shop-records');
    mkdirSync(state);
  });

  test('[p10] creates a pair that both checks pass once each is a git repository', async () => {
    const init = await runPuni(
      ['burokrat', 'repo', 'init', '--name', 'shop', '--owner', 'acme'],
      state,
    );
    expect([init.code, init.stderr]).toEqual([0, '']);
    expect(init.stdout).toStartWith(
      `created system-state ${state}\ncreated system-records ${records}\nnext: create https://github.com/acme/shop and https://github.com/acme/shop-records (private) on GitHub, then:\n`,
    );
    expect(readRulesSection(readFileSync(join(state, 'AGENTS.md'), 'utf8'))).toBe(
      readRulesSection(readFileSync(join(checkout, 'AGENTS.md'), 'utf8')),
    );
    for (const root of [state, records]) {
      expect([
        lstatSync(join(root, 'CLAUDE.md')).isSymbolicLink(),
        readlinkSync(join(root, 'CLAUDE.md')),
      ]).toEqual([true, 'AGENTS.md']);
    }
    expect(readFileSync(join(records, 'AGENTS.md'), 'utf8')).toContain(
      '`plans/`, `research/`, `ideas/`. An idea is kept for later, and says\n  "Idea", "Why not now", "When it is a go".',
    );
    runGit(state, ['init', '-q']);
    runGit(records, ['init', '-q']);
    expect(await runPuni(['burokrat', 'check'], state)).toEqual({
      code: 0,
      stdout: 'ok: system-state, 34 rules, no findings.\n',
      stderr: '',
    });
    expect(await runPuni(['burokrat', 'check', '--repo', 'system-records'], state)).toEqual({
      code: 0,
      stdout: 'ok: system-records, 21 rules, no findings.\n',
      stderr: '',
    });
  });

  test('[p20] a new pair is pinned at the latest rules: upgrade has nothing to do; a later pin is refused', async () => {
    expect(
      (await runPuni(['burokrat', 'repo', 'init', '--name', 'shop', '--owner', 'acme'], state))
        .code,
    ).toBe(0);
    runGit(state, ['init', '-q']);
    const pinned = readFileSync(join(state, 'puni.json'), 'utf8');
    const { 'rules-version': rules } = JSON.parse(pinned) as { 'rules-version': number };
    expect(rules).toBe(latestRulesVersion);
    expect(await runPuni(['burokrat', 'repo', 'upgrade'], state)).toEqual({
      code: 0,
      stdout: `ok: rules version ${String(rules)} is already the latest this puni knows\n`,
      stderr: '',
    });
    writeFileSync(
      join(state, 'puni.json'),
      pinned.replace(`"rules-version":${String(rules)}`, '"rules-version":99'),
    );
    const refusal = `error: puni.json pins rules version 99, but puni ${cliPackage.version} knows only up to rules version ${String(rules)}; upgrade puni\n`;
    for (const args of [['check'], ['repo', 'upgrade']]) {
      expect(await runPuni(['burokrat', ...args], state)).toEqual({
        code: 2,
        stdout: '',
        stderr: refusal,
      });
    }
  });

  test('[p20] a pair at 13 upgrades to the latest rules and adds ideas/ to the records AGENTS.md', async () => {
    await runPuni(['burokrat', 'repo', 'init', '--name', 'shop', '--owner', 'acme'], state);
    runGit(state, ['init', '-q']);
    runGit(records, ['init', '-q']);
    const pin = join(state, 'puni.json');
    writeFileSync(
      pin,
      readFileSync(pin, 'utf8').replace(
        `"rules-version":${String(latestRulesVersion)}`,
        `"rules-version":${String(ideaRulesVersion - 1)}`,
      ),
    );
    const at = join(records, 'AGENTS.md');
    const named = readFileSync(at, 'utf8');
    const before = named.replace(/`research\/`, `ideas\/`\. An idea[^.]*go"/u, '`research/`');
    expect(before).not.toContain('`ideas/`');
    writeFileSync(at, before);
    expect(await runPuni(['burokrat', 'repo', 'upgrade'], state)).toEqual({
      code: 0,
      stdout: `upgraded: rules version ${String(ideaRulesVersion - 1)} -> ${String(latestRulesVersion)}\n`,
      stderr: '',
    });
    expect(readFileSync(at, 'utf8')).toBe(
      before.replace('`research/`', '`research/`, `ideas/` (kept for later)'),
    );
  });

  test('[p30] a pair at 5 upgrades after the broken supersession, missing statuses, and missing form-2 data are fixed', async () => {
    await runPuni(['burokrat', 'repo', 'init', '--name', 'shop', '--owner', 'acme'], state);
    runGit(state, ['init', '-q']);
    runGit(records, ['init', '-q']);
    const pin = join(state, 'puni.json');
    const pinned = readFileSync(pin, 'utf8').replace(
      `"rules-version":${String(latestRulesVersion)}`,
      '"rules-version":5',
    );
    writeFileSync(pin, pinned);
    const agents = readFileSync(join(records, 'AGENTS.md'), 'utf8');
    const plan = 'nav/plans/2031-04-06-new.md';
    const research = 'nav/research/2031-04-05-old.md';
    const write = (path: string, kind: string, extra: string) => {
      writeRepositoryFile(
        records,
        path,
        `---\npuni-doc-type: record\nkind: ${kind}\ntitle: A note\ndate: ${path.split('/')[2]?.slice(0, 10) ?? ''}\ncommit: abc1234\ntopics: notes\nsummary: What it says.\n${extra}---\n\nBody.\n`,
      );
    };
    write(plan, 'plan', `supersedes: ${research}\n`);
    write(research, 'research', `superseded-by: ${plan}\n`);
    const checkRecords = ['burokrat', 'check', '--repo', 'system-records'];
    expect(await runPuni(checkRecords, state)).toEqual({
      code: 0,
      stdout:
        'ok: system-records, 11 rules, no findings.\nnewer: puni.json pins rules version 5; later rules versions add or change: records.agents-kinds, records.build-report, records.data, records.front-matter, records.idea, records.idea-due, records.layout, records.plan, records.points, records.supersession; run puni burokrat repo upgrade\n',
      stderr: '',
    });
    const refused = await runPuni(['burokrat', 'repo', 'upgrade'], state);
    expect(refused.code).toBe(1);
    expect(refused.stdout).toContain(
      `records.supersession ${plan}: supersedes ${research}, which is of kind research, not plan;`,
    );
    expect(refused.stdout).toContain(`records.layout ${plan}: is not a status directory;`);
    expect(refused.stdout).toContain(`records.front-matter ${plan}: has no status;`);
    expect(refused.stdout).toEndWith('puni.json stays at rules version 5.\n');
    expect(readFileSync(pin, 'utf8')).toBe(pinned);
    rmSync(join(records, plan));
    rmSync(join(records, research));
    const draft = 'nav/plans/010-draft/2031-04-06-new.md';
    const completedResearch = 'nav/research/040-completed/2031-04-05-old.md';
    writeRepositoryFile(records, draft, stampedRecord(draft));
    writeRepositoryFile(records, completedResearch, stampedRecord(completedResearch));
    const missingPlan = await runPuni(['burokrat', 'repo', 'upgrade'], state);
    expect(missingPlan.code).toBe(1);
    expect(missingPlan.stdout).toContain('records.plan ' + draft + ': has no form-2 plan data;');
    expect(readFileSync(pin, 'utf8')).toBe(pinned);

    const at = '2031-04-06T10:00:00Z';
    const document = {
      schema: 'puni.plan/7',
      revision: 1,
      run: {
        ...{ id: 'run-one', workflow: 'plan', definitionDigest: 'd'.repeat(64) },
        ...{ startedAt: at, endedAt: at },
      },
      ...{ replaces: [], reshaped: false, size: 'normal', settings: {} },
      ...{ rounds: [], reviews: [], points: [], confidence: 100 },
      calibration: { brier: { score: null, of: 0 }, recommended: { hits: 0, of: 0 } },
      outcome: 'abandoned',
      reason: 'Work stopped before a draft was made.',
    } satisfies PuniPlanForm2;
    const fence = ['```json puni-data', JSON.stringify(document), '```'].join('\n');
    writeRepositoryFile(records, draft, stampedRecord(draft) + '\n' + fence + '\n');
    expect(await runPuni(['burokrat', 'repo', 'upgrade'], state)).toEqual({
      code: 0,
      stdout: `upgraded: rules version 5 -> ${String(latestRulesVersion)}\n`,
      stderr: '',
    });
    expect(readFileSync(join(records, 'AGENTS.md'), 'utf8')).toBe(agents);
    expect(await runPuni(checkRecords, state)).toEqual({
      code: 0,
      stdout: 'ok: system-records, 21 rules, no findings.\n',
      stderr: '',
    });
  });

  test('[p20] the owner defaults to the owner of the checkout puni runs from', async () => {
    const owner = JSON.parse(readFileSync(join(checkout, 'puni.json'), 'utf8')) as {
      'all-repos': { remote: { url: string } }[];
    };
    const url = owner['all-repos'][0]?.remote.url ?? '';
    const init = await runPuni(['burokrat', 'repo', 'init', '--name', 'shop'], state);
    expect(init.code).toBe(0);
    expect(init.stdout).toContain(`next: create ${url.replace(/[^/]+$/u, 'shop')} and `);
  });

  test('[p20] a directory holding anything but .git is refused, exit 2, and nothing is created', async () => {
    writeFileSync(join(state, 'notes.md'), 'mine\n');
    expect(await runPuni(['burokrat', 'repo', 'init', '--name', 'shop'], state)).toEqual({
      code: 2,
      stdout: '',
      stderr: `error: ${state} holds notes.md; a new repository starts in an empty directory, where only .git may exist\n`,
    });
    expect(existsSync(records)).toBe(false);
    expect(readdirSync(state)).toEqual(['notes.md']);
  });

  test('[p20] an existing records directory is refused, exit 2, and the empty directory stays empty', async () => {
    mkdirSync(records);
    runGit(state, ['init', '-q']);
    expect(await runPuni(['burokrat', 'repo', 'init', '--name', 'shop'], state)).toEqual({
      code: 2,
      stdout: '',
      stderr: `error: ${records} already exists; a new repository goes where nothing is\n`,
    });
    expect(readdirSync(state)).toEqual(['.git']);
    expect(readdirSync(records)).toEqual([]);
  });
});
