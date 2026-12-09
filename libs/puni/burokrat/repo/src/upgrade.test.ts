import { describe, expect, test } from 'bun:test';
import {
  checkoutModule,
  formatRegistry,
  type PuniLatestRules,
  type PuniRepositoryType,
  type PuniUpgradeTexts,
} from '@puni-monorepo/shared-checkout';
import type { PuniRuleFinding } from '@puni-monorepo/shared-failures';
import {
  closeAfterEach,
  runTestCliCommand,
  fixtureRemotes,
  type PuniMemoryTree,
  createMemoryHost,
} from '@puni-monorepo/shared-testing';
import { DiBag } from 'di-bag';
import { repoCommandBindings } from './group';
import { burokratRepoModule } from './module';

const track = closeAfterEach();

const latestText = '## Rules\n\n1. **Keep it.** The latest rules.\n';
const oldText = '## Rules\n\n1. **Keep it.** The first rules.\n';
const here = '/w/shop';
const agents = (section: string, after = '') =>
  `# shop\n\n## Working here\n\n- Anything.\n\n${section}${after}`;
const registry = (rules: number) =>
  `${JSON.stringify(JSON.parse(formatRegistry('system-state', fixtureRemotes, rules)), null, 2)}\n`;

/** puni.json as older puni wrote it, pinning `rules` under the key `rules`. */
const legacyRegistry = (rules: number) => registry(rules).replace('"rules-version"', '"rules"');

const later = (rule: string): PuniRuleFinding => ({
  rule,
  path: 'later.md',
  message: 'exists',
  remedy: 'remove later.md',
});

type Judged = Readonly<Record<PuniRepositoryType, readonly PuniRuleFinding[]>>;

/** The records checkout beside `/w/shop`, as its registry names it. */
const records = '/w/demo-records';

/**
 * A repository at `/w/shop` pinned at `pin`, its `AGENTS.md` holding `target`, upgraded by
 * latest rules of `rulesVersion` (2 unless given) that find `findings` and whose rules text is
 * `latestText`, by a puni shipping the `AGENTS.md` `shipped`.
 */
function open({
  pin = 1,
  rulesVersion = 2,
  findings = { 'system-state': [], 'system-records': [] },
  target = agents(oldText),
  shipped = agents(latestText),
  tree = {},
}: {
  pin?: number;
  rulesVersion?: number;
  findings?: Judged;
  target?: string;
  shipped?: string;
  tree?: PuniMemoryTree;
} = {}) {
  const judged: { cwd: string; texts: PuniUpgradeTexts }[] = [];
  const latestRules: PuniLatestRules = {
    rulesVersion,
    judge(cwd, texts) {
      judged.push({ cwd, texts });
      return findings;
    },
    holdsRulesOf: (section, at) => section === latestText && at === rulesVersion,
  };
  const host = createMemoryHost({
    [`${here}/puni.json`]: registry(pin),
    [`${here}/AGENTS.md`]: target,
    [`${here}/deep`]: { directory: true },
    ...tree,
  });
  const container = track(
    DiBag.createBuilder()
      .withInstalledModules([checkoutModule, burokratRepoModule])
      .withServices(host.services)
      .withServices({
        programSource: () => ({ version: '9.8.7', agents: shipped, owner: 'acme' }),
        latestRules: () => latestRules,
      })
      .buildContainer(),
  );
  const run = () =>
    runTestCliCommand(
      { commands: repoCommandBindings, services: container.resolve('burokratRepoServices') },
      'burokrat repo upgrade',
      { kind: 'burokrat repo upgrade' },
      `${here}/deep`,
    );
  const file = (path: string, root = here) => host.nodes.get(`${root}/${path}`);
  return { host, run, file, judged };
}

describe('burokrat repo upgrade', () => {
  test('[p20] with no findings at the latest rules version it rewrites the rules, repins puni.json and says so', async () => {
    const { run, file, judged } = open();
    expect(await run()).toEqual({
      code: 0,
      stdout: 'upgraded: rules version 1 -> 2\n',
      stderr: '',
    });
    expect(judged).toEqual([
      {
        cwd: `${here}/deep`,
        texts: { 'system-state': { 'AGENTS.md': agents(latestText) }, 'system-records': {} },
      },
    ]);
    expect(file('puni.json')).toBe(registry(2));
    expect(file('AGENTS.md')).toBe(agents(latestText));
  });

  test('[p30] a source section that ends its file goes mid-file with one blank line before the next heading', async () => {
    const { run, file } = open({ target: agents(`${oldText}\n\n\n`, '## Later\n\nkept\n') });
    expect((await run()).code).toBe(0);
    expect(file('AGENTS.md')).toBe(agents(`${latestText}\n`, '## Later\n\nkept\n'));
  });

  test('[p20] with findings in either repository it prints each, changes nothing and exits 1', async () => {
    const { host, run } = open({
      findings: {
        'system-state': [later('demo.a'), later('demo.b')],
        'system-records': [later('demo.c')],
      },
    });
    const before = new Map(host.nodes);
    expect(await run()).toEqual({
      code: 1,
      stdout: [
        'demo.a later.md: exists; fix: remove later.md',
        'demo.b later.md: exists; fix: remove later.md',
        'fail: system-state at rules version 2, 2 findings.',
        'demo.c later.md: exists; fix: remove later.md',
        'fail: system-records at rules version 2, 1 finding.',
        'puni.json stays at rules version 1.',
        '',
      ].join('\n'),
      stderr: '',
    });
    expect(host.nodes).toEqual(before);
  });

  test('[p20] findings only in the records repository still refuse the upgrade', async () => {
    const { run, file } = open({
      findings: { 'system-state': [], 'system-records': [later('demo.c')] },
    });
    expect((await run()).stdout).toBe(
      'demo.c later.md: exists; fix: remove later.md\nfail: system-records at rules version 2, 1 finding.\npuni.json stays at rules version 1.\n',
    );
    expect(file('puni.json')).toBe(registry(1));
  });

  test('[p30] a puni.json pinning under the older rules key is repinned under rules-version', async () => {
    const { run, file } = open({ tree: { [`${here}/puni.json`]: legacyRegistry(1) } });
    expect((await run()).stdout).toBe('upgraded: rules version 1 -> 2\n');
    expect(file('puni.json')).toBe(registry(2));
  });

  test('[p30] at the latest rules version under the older rules key it rewrites only that key, judging nothing', async () => {
    const { run, file, judged } = open({
      pin: 2,
      tree: { [`${here}/puni.json`]: legacyRegistry(2) },
    });
    expect(await run()).toEqual({
      code: 0,
      stdout:
        'ok: rules version 2 is already the latest this puni knows; puni.json now pins it under rules-version, not rules\n',
      stderr: '',
    });
    expect([judged, file('puni.json'), file('AGENTS.md')]).toEqual([
      [],
      registry(2),
      agents(oldText),
    ]);
  });

  test('[p20] at the latest rules version it says so, judges nothing and exits 0', async () => {
    const { host, run, judged } = open({ pin: 2 });
    const before = new Map(host.nodes);
    expect(await run()).toEqual({
      code: 0,
      stdout: 'ok: rules version 2 is already the latest this puni knows\n',
      stderr: '',
    });
    expect([judged, host.nodes]).toEqual([[], before]);
  });

  test.each([
    [
      'a pin past the latest rules version',
      { pin: 5 },
      'error: puni.json pins rules version 5, but puni 9.8.7 knows only up to rules version 2; upgrade puni\n',
    ],
  ] as const)(
    '[p20] %s is refused: exit 2, nothing judged or written',
    async (_name, options, stderr) => {
      const { host, run, judged } = open(options);
      const before = new Map(host.nodes);
      expect(await run()).toEqual({ code: 2, stdout: '', stderr });
      expect([judged, host.nodes]).toEqual([[], before]);
    },
  );

  test.each([
    [
      'a shipped AGENTS.md without its rules',
      { shipped: '# puni\n' },
      'error: the AGENTS.md puni 9.8.7 ships has no ## Rules section to copy\n',
    ],
    [
      'a shipped AGENTS.md of an older rules version',
      { shipped: agents(oldText) },
      'error: the AGENTS.md puni 9.8.7 ships holds an older rules version than 2; build puni from a checkout that holds rules version 2\n',
    ],
    [
      'an AGENTS.md here without its rules',
      { target: '# shop\n' },
      `error: ${here}/AGENTS.md has no ## Rules section to rewrite\n`,
    ],
  ] as const)(
    '[p30] %s is defective before judging: exit 1, nothing written',
    async (_name, options, stderr) => {
      const { host, run, judged } = open(options);
      const before = new Map(host.nodes);
      expect(await run()).toEqual({ code: 1, stdout: '', stderr });
      expect([judged, host.nodes]).toEqual([[], before]);
    },
  );

  test('[p30] raised to rules version 4 it opens each entry file declaring no type with its front matter', async () => {
    const readme = '---\ntitle: Shop\n---\n\n# shop\n';
    const { run, file, judged } = open({
      pin: 3,
      rulesVersion: 4,
      tree: {
        [`${here}/README.md`]: readme,
        [`${records}/AGENTS.md`]: '# demo-records\n',
        [`${records}/.git`]: { directory: true },
      },
    });
    expect(await run()).toEqual({
      code: 0,
      stdout: 'upgraded: rules version 3 -> 4\n',
      stderr: '',
    });
    const declared = {
      'system-state': {
        'AGENTS.md': `---\npuni-doc-type: agents\n---\n\n${agents(latestText)}`,
        'README.md': '---\npuni-doc-type: readme\ntitle: Shop\n---\n\n# shop\n',
      },
      'system-records': { 'AGENTS.md': '---\npuni-doc-type: agents\n---\n\n# demo-records\n' },
    };
    expect(judged.map(({ texts }) => texts)).toEqual([declared]);
    expect([file('AGENTS.md'), file('README.md'), file('AGENTS.md', records)]).toEqual([
      declared['system-state']['AGENTS.md'],
      declared['system-state']['README.md'],
      declared['system-records']['AGENTS.md'],
    ]);
  });

  test('[p30] raised to rules version 4 it leaves an entry file that declares a type, and a missing one, alone', async () => {
    const typed = `---\npuni-doc-type: agents\n---\n\n${agents(oldText)}`;
    const { run, file, judged } = open({
      pin: 3,
      rulesVersion: 4,
      target: typed,
      tree: { [`${records}/AGENTS.md`]: '---\npuni-doc-type: agents\n---\n\n# r\n' },
    });
    expect((await run()).code).toBe(0);
    expect(judged.map(({ texts }) => texts)).toEqual([
      {
        'system-state': { 'AGENTS.md': `---\npuni-doc-type: agents\n---\n\n${agents(latestText)}` },
        'system-records': {},
      },
    ]);
    expect([file('README.md'), file('AGENTS.md', records)]).toEqual([
      undefined,
      '---\npuni-doc-type: agents\n---\n\n# r\n',
    ]);
  });

  test('[p30] raised to rules version 4 with no records checkout beside it, it declares the state files and judges', async () => {
    const { run, judged } = open({
      pin: 3,
      rulesVersion: 4,
      findings: { 'system-state': [], 'system-records': [later('repository.checkout')] },
    });
    expect((await run()).code).toBe(1);
    expect(judged.map(({ texts }) => texts['system-records'])).toEqual([{}]);
  });

  test('[p30] raised from 1 to 2 it declares no type: types start at rules version 4', async () => {
    const { run, file } = open({ tree: { [`${here}/README.md`]: '# shop\n' } });
    expect((await run()).code).toBe(0);
    expect(file('README.md')).toBe('# shop\n');
  });

  test('[p20] no puni.json above the directory is defective: exit 1', async () => {
    const { host, run } = open();
    host.nodes.delete(`${here}/puni.json`);
    const outcome = await run();
    expect([outcome.code, outcome.stdout]).toEqual([1, '']);
    expect(outcome.stderr).toStartWith(
      `error: no puni.json in ${here}/deep or any directory above it; `,
    );
  });
});
