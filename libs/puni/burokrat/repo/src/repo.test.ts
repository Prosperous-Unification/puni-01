import { describe, expect, test } from 'bun:test';
import { checkoutModule, formatRegistry, readRulesSection } from '@puni-monorepo/shared-checkout';
import {
  closeAfterEach,
  removeScratchDirectoriesAfterEach,
  runGit,
  runTestCliCommand,
  testEnv,
  type PuniMemoryTree,
  createMemoryHost,
  writeRepositoryFile,
} from '@puni-monorepo/shared-testing';
import { DiBag } from 'di-bag';
import type { PuniRepoInitRequest } from './contract';
import { repoCommandBindings } from './group';
import { burokratRepoModule } from './module';

const track = closeAfterEach();
const scratch = removeScratchDirectoriesAfterEach();

const rules = '## Rules\n\n1. **Keep it.** Exactly as it is.\n';
/** The `AGENTS.md` the program under test ships. */
const shippedAgents = `# demo\n\n## Working here\n\n- Anything.\n\n${rules}`;
const here = '/w/shop';
const records = '/w/shop-records';

function open(
  tree: PuniMemoryTree = { [here]: { directory: true } },
  agents = shippedAgents,
  rulesVersion = 3,
) {
  const host = createMemoryHost(tree);
  const container = track(
    DiBag.createBuilder()
      .withInstalledModules([checkoutModule, burokratRepoModule])
      .withServices(host.services)
      .withServices({
        programSource: () => ({ version: '9.8.7', agents, owner: 'acme' }),
        latestRules: () => ({
          rulesVersion,
          judge: () => ({ 'system-state': [], 'system-records': [] }),
          holdsRulesOf: (section: string, pin: number) => section === rules && pin === rulesVersion,
        }),
      })
      .buildContainer(),
  );
  const tables = () => ({
    commands: repoCommandBindings,
    services: container.resolve('burokratRepoServices'),
  });
  const run = (changes: Partial<PuniRepoInitRequest> = {}) =>
    runTestCliCommand(
      tables(),
      'burokrat repo init',
      { kind: 'burokrat repo init', name: 'shop', ...changes },
      here,
    );
  const service = () => tables().services['burokrat repo init'];
  const created = () =>
    [...host.nodes]
      .filter(([, node]) => !(typeof node === 'object' && 'directory' in node))
      .map(([path]) => path)
      .sort();
  return { host, run, created, service };
}

describe('[p20] the burokrat repo init service', () => {
  test('creates the pair in the workspace root of its env and answers the outcome as data', async () => {
    const { service } = open();
    const repoInit = service();

    const { output } = await repoInit.run({ input: { name: 'shop' }, env: testEnv(here) });

    expect(repoInit.name).toBe('burokrat repo init');
    expect(output).toMatchObject({
      state: { root: here, url: 'https://github.com/acme/shop' },
      records: { root: records, url: 'https://github.com/acme/shop-records' },
    });
  });
});

describe('burokrat repo init', () => {
  test('[p10] creates the system-state repository here and its records beside it, and says what is next', async () => {
    const { host, run, created } = open();
    expect(await run()).toEqual({
      code: 0,
      stdout: [
        `created system-state ${here}`,
        `created system-records ${records}`,
        'next: create https://github.com/acme/shop and https://github.com/acme/shop-records (private) on GitHub, then:',
        `  git -C ${here} init`,
        `  git -C ${here} add -A && git -C ${here} commit -m 'Start'`,
        `  git -C ${here} remote add origin https://github.com/acme/shop.git && git -C ${here} push -u origin HEAD`,
        `  git -C ${records} init`,
        `  git -C ${records} add -A && git -C ${records} commit -m 'Start'`,
        `  git -C ${records} remote add origin https://github.com/acme/shop-records.git && git -C ${records} push -u origin HEAD`,
        '',
      ].join('\n'),
      stderr: '',
    });
    expect(created()).toEqual(
      [
        `${here}/.gitignore`,
        `${here}/AGENTS.md`,
        `${here}/CLAUDE.md`,
        `${here}/README.md`,
        `${here}/puni.json`,
        `${records}/.gitignore`,
        `${records}/AGENTS.md`,
        `${records}/CLAUDE.md`,
      ].sort(),
    );
    const text = (path: string) => {
      const node = host.nodes.get(path);
      if (typeof node !== 'string') throw new Error(`${path} is no file`);
      return node;
    };
    expect(text(`${here}/puni.json`)).toBe(
      `${formatRegistry(
        'system-state',
        {
          'system-state': 'https://github.com/acme/shop',
          'system-records': 'https://github.com/acme/shop-records',
        },
        3,
      )}\n`,
    );
    const agents = text(`${here}/AGENTS.md`);
    expect(readRulesSection(agents)).toBe(rules);
    expect(agents).toStartWith('---\npuni-doc-type: agents\n---\n\n# shop\n');
    expect(agents).toContain('<https://github.com/acme/shop-records>');
    expect(agents).toContain('`../shop-records`');
    expect(agents).not.toContain('{{');
    expect(agents).toContain('`puni burokrat wiki map`');
    expect(text(`${here}/README.md`)).toContain('`puni burokrat wiki map`');
    expect(text(`${here}/README.md`)).toStartWith('---\npuni-doc-type: readme\n---\n\n# shop\n');
    expect(text(`${records}/AGENTS.md`)).toStartWith(
      '---\npuni-doc-type: agents\n---\n\n# shop-records\n\nRecords for `shop`',
    );
    expect(text(`${records}/AGENTS.md`)).not.toContain('{{');
    for (const root of [here, records]) {
      expect(host.nodes.get(`${root}/CLAUDE.md`)).toEqual({ symlink: 'AGENTS.md' });
    }
  });

  test('[p20] the records repository ignores the state files of runs, and no other file of dash', async () => {
    const { host, run } = open();
    expect((await run()).code).toBe(0);
    const root = scratch.createDirectory('puni-ignored-');
    runGit(root, ['init', '-q']);
    const ignoring = host.nodes.get(`${records}/.gitignore`);
    writeRepositoryFile(root, '.gitignore', typeof ignoring === 'string' ? ignoring : '');
    const state = 'dash/runs/2031-04-05-plan-x.sqlite';
    const siblings = ['', '-wal', '-shm', '.answers.jsonl', '.lock', '.progress.jsonl'];
    const ignored = siblings.map((sibling) => `${state}${sibling}`);
    const asked = [...ignored, 'dash/progress/a.md', 'nav/dash/runs/a.md', '.gitignore'];
    const args = ['-c', 'core.excludesFile=/dev/null', 'check-ignore', ...asked];
    const child = Bun.spawnSync(['git', ...args], { cwd: root });
    expect(child.stdout.toString().trim().split('\n')).toEqual(ignored);
    expect(host.nodes.get(`${here}/.gitignore`)).toBe('.DS_Store\n.idea/\n');
  });

  test.each([
    [5, '`plans/`, `research/`'],
    [6, '`plans/`, `research/`'],
    [
      7,
      "`plans/`, `research/`. A record\n  lies in the directory of its status inside its kind's: `010-draft/`, `020-confirmed/`, `030-in-progress/`, `040-completed/`",
    ],
  ])(
    '[p30] at rules version %p the records AGENTS.md names %s',
    async (rulesVersion, directories) => {
      const { host, run } = open(undefined, undefined, rulesVersion);
      expect((await run()).code).toBe(0);
      expect(host.nodes.get(`${records}/AGENTS.md`)).toContain(
        `\n- \`nav/\`: what is intended or being weighed. ${directories}.\n`,
      );
    },
  );

  test('[p20] a directory git already initialised needs no git init; --owner names the owner', async () => {
    const { run } = open({ [`${here}/.git/HEAD`]: 'ref: refs/heads/main\n' });
    const { code, stdout } = await run({ owner: 'other' });
    expect(code).toBe(0);
    expect(stdout).toContain('next: create https://github.com/other/shop and ');
    expect(stdout).not.toContain(`git -C ${here} init`);
    expect(stdout).toContain(`git -C ${records} init`);
  });

  test.each([
    [
      'a file in the directory',
      { [`${here}/notes.md`]: 'x' },
      {},
      `error: ${here} holds notes.md; a new repository starts in an empty directory, where only .git may exist\n`,
    ],
    [
      'an existing records directory',
      { [here]: { directory: true }, [records]: { directory: true } },
      {},
      `error: ${records} already exists; a new repository goes where nothing is\n`,
    ],
    [
      'a name GitHub refuses',
      { [here]: { directory: true } },
      { name: '../x' },
      'error: --name "../x" is refused; expected letters, digits, ".", "_" and "-", not starting with "." nor ending in ".git"\n',
    ],
    [
      'a name ending in .git',
      { [here]: { directory: true } },
      { name: 'shop.git' },
      'error: --name "shop.git" is refused; expected letters, digits, ".", "_" and "-", not starting with "." nor ending in ".git"\n',
    ],
    [
      'an owner GitHub refuses',
      { [here]: { directory: true } },
      { owner: 'a/b' },
      'error: --owner "a/b" is refused; expected letters, digits and hyphens\n',
    ],
  ] as const)(
    '[p20] %s is refused with one error line and exit 2, writing nothing',
    async (_name, tree, changes, stderr) => {
      const { host, run } = open(tree);
      const before = new Map(host.nodes);
      expect(await run(changes)).toEqual({ code: 2, stdout: '', stderr });
      expect(host.nodes).toEqual(before);
    },
  );

  test('[p20] a shipped AGENTS.md without its rules is defective: exit 1, nothing written', async () => {
    const { created, run } = open({ [here]: { directory: true } }, '# demo\n');
    expect(await run()).toEqual({
      code: 1,
      stdout: '',
      stderr: `error: the AGENTS.md puni 9.8.7 ships has no ## Rules section to copy; fix: build puni from a checkout whose AGENTS.md holds its rules\n`,
    });
    expect(created()).toEqual([]);
  });

  test('[p30] a shipped AGENTS.md of an older rules version is defective: exit 1, nothing written', async () => {
    const { created, run } = open(
      { [here]: { directory: true } },
      '# demo\n\n## Rules\n\n1. Older.\n',
    );
    expect(await run()).toEqual({
      code: 1,
      stdout: '',
      stderr: `error: the AGENTS.md puni 9.8.7 ships holds an older rules version than 3; build puni from a checkout that holds rules version 3\n`,
    });
    expect(created()).toEqual([]);
  });

  test('[p20] it reads nothing of a puni checkout: the host holds only the directory it sets up', async () => {
    const { created, run } = open({ [here]: { directory: true } });
    expect((await run()).code).toBe(0);
    expect(created()).toContain(`${here}/AGENTS.md`);
  });
});
