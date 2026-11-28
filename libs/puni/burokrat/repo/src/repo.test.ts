import { describe, expect, test } from 'bun:test';
import { checkoutModule, formatRegistry, readRulesSection } from '@puni-monorepo/shared-checkout';
import {
  closeAfterEach,
  testEnv,
  testEnvServices,
  fixtureRemotes,
  type MemoryTree,
  memoryHost,
} from '@puni-monorepo/shared-testing';
import { DiBag } from 'di-bag';
import type { RepoInitRequest } from './contract';
import { burokratRepoModule } from './module';

const track = closeAfterEach();

const source = '/opt/demo';
const rules = '## Rules\n\n1. **Keep it.** Exactly as it is.\n';
const sourceTree: MemoryTree = {
  [`${source}/puni.json`]: formatRegistry('system-state', fixtureRemotes, 1),
  [`${source}/AGENTS.md`]: `# demo\n\n## Working here\n\n- Anything.\n\n${rules}`,
};
const here = '/w/shop';
const records = '/w/shop-records';

function open(tree: MemoryTree = { ...sourceTree, [here]: { directory: true } }) {
  const host = memoryHost(tree);
  const container = track(
    DiBag.createBuilder()
      .withInstalledModules([checkoutModule, burokratRepoModule])
      .withServices(host.services)
      .withServices(testEnvServices)
      .withServices({
        programSource: () => ({ directory: `${source}/apps/puni/cli/src`, version: '9.8.7' }),
        latestRules: () => ({
          epoch: 3,
          judge: () => ({ 'system-state': [], 'system-records': [] }),
          holdsRulesOf: (section: string, epoch: number) => section === rules && epoch === 3,
        }),
      })
      .buildContainer(),
  );
  const run = async (changes: Partial<RepoInitRequest> = {}) => {
    let stdout = '';
    let stderr = '';
    const call = container.createChildContainer(['serviceEnv'], {
      serviceEnv: () => testEnv(here),
    });
    const code = await call.resolve('burokratRepoInitCommand').run(
      { kind: 'repo init', name: 'shop', ...changes },
      {
        cwd: here,
        stdout: (text) => {
          stdout += text;
        },
        stderr: (text) => {
          stderr += text;
        },
      },
    );
    await call.close();
    return { code, stdout, stderr };
  };
  const service = () => container.resolve('burokratRepoInitService');
  const created = () =>
    [...host.nodes]
      .filter(
        ([path, node]) =>
          !path.startsWith(`${source}/`) && !(typeof node === 'object' && 'directory' in node),
      )
      .map(([path]) => path)
      .sort();
  return { host, run, created, service };
}

describe('the burokrat repo init service', () => {
  test('creates the pair in the workspace root of its env and answers the outcome as data', async () => {
    const { service } = open();
    const repoInit = service();

    const { output } = await repoInit.run({ input: { name: 'shop' }, env: testEnv(here) });

    expect(repoInit.name).toBe('burokrat repo init');
    expect(output).toMatchObject({
      kind: 'created',
      state: { root: here, url: 'https://github.com/acme/shop' },
      records: { root: records, url: 'https://github.com/acme/shop-records' },
    });
  });
});

describe('burokrat repo init', () => {
  test('creates the system-state repository here and its records beside it, and says what is next', async () => {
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
      expect(text(`${root}/.gitignore`)).toBe('.DS_Store\n.idea/\n');
    }
  });

  test('a directory git already initialised needs no git init; --owner names the owner', async () => {
    const { run } = open({ ...sourceTree, [`${here}/.git/HEAD`]: 'ref: refs/heads/main\n' });
    const { code, stdout } = await run({ owner: 'other' });
    expect(code).toBe(0);
    expect(stdout).toContain('next: create https://github.com/other/shop and ');
    expect(stdout).not.toContain(`git -C ${here} init`);
    expect(stdout).toContain(`git -C ${records} init`);
  });

  test.each([
    [
      'a file in the directory',
      { ...sourceTree, [`${here}/notes.md`]: 'x' },
      {},
      `error: ${here} holds notes.md; a new repository starts in an empty directory, where only .git may exist\n`,
    ],
    [
      'an existing records directory',
      { ...sourceTree, [here]: { directory: true }, [records]: { directory: true } },
      {},
      `error: ${records} already exists; a new repository goes where nothing is\n`,
    ],
    [
      'a name GitHub refuses',
      { ...sourceTree, [here]: { directory: true } },
      { name: '../x' },
      'error: --name "../x" is refused; expected letters, digits, ".", "_" and "-", not starting with "." nor ending in ".git"\n',
    ],
    [
      'a name ending in .git',
      { ...sourceTree, [here]: { directory: true } },
      { name: 'shop.git' },
      'error: --name "shop.git" is refused; expected letters, digits, ".", "_" and "-", not starting with "." nor ending in ".git"\n',
    ],
    [
      'an owner GitHub refuses',
      { ...sourceTree, [here]: { directory: true } },
      { owner: 'a/b' },
      'error: --owner "a/b" is refused; expected letters, digits and hyphens\n',
    ],
  ] as const)(
    '%s is refused with one error line and exit 2, writing nothing',
    async (_name, tree, changes, stderr) => {
      const { host, run } = open(tree);
      const before = new Map(host.nodes);
      expect(await run(changes)).toEqual({ code: 2, stdout: '', stderr });
      expect(host.nodes).toEqual(before);
    },
  );

  test('a source AGENTS.md without its rules is defective: exit 1, nothing written', async () => {
    const { created, run } = open({
      ...sourceTree,
      [`${source}/AGENTS.md`]: '# demo\n',
      [here]: { directory: true },
    });
    expect(await run()).toEqual({
      code: 1,
      stdout: '',
      stderr: `error: ${source}/AGENTS.md has no ## Rules section to copy; fix: run puni from a checkout whose AGENTS.md holds its rules\n`,
    });
    expect(created()).toEqual([]);
  });

  test('a source holding the rules of an older epoch is refused: exit 2, nothing written', async () => {
    const { created, run } = open({
      ...sourceTree,
      [`${source}/AGENTS.md`]: '# demo\n\n## Rules\n\n1. Older.\n',
      [here]: { directory: true },
    });
    expect(await run()).toEqual({
      code: 2,
      stdout: '',
      stderr: `error: the checkout puni runs from holds the rules of an older epoch than 3 in ${source}/AGENTS.md; run puni from a checkout that holds the rules of epoch 3\n`,
    });
    expect(created()).toEqual([]);
  });

  test('a source with no puni.json is defective: exit 1', async () => {
    const { run } = open({ [`${source}/AGENTS.md`]: rules, [here]: { directory: true } });
    const outcome = await run();
    expect([outcome.code, outcome.stdout]).toEqual([1, '']);
    expect(outcome.stderr).toStartWith(
      `error: no puni.json in ${source}/apps/puni/cli/src or any directory above it; `,
    );
  });
});
