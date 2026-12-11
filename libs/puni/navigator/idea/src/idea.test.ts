import { describe, expect, test } from 'bun:test';
import { checkoutModule, formatRegistry } from '@puni-monorepo/shared-checkout';
import { ideaRulesVersion, recordsModule } from '@puni-monorepo/shared-records';
import {
  closeAfterEach,
  runTestCliCommand,
  fixtureRemotes,
  type PuniMemoryHostOptions,
  type PuniMemoryTree,
  createMemoryHost,
} from '@puni-monorepo/shared-testing';
import { DiBag } from 'di-bag';
import type { PuniIdeaAddRequest } from './contract';
import { ideaCommandBindings } from './group';
import { navigatorIdeaModule } from './module';

const track = closeAfterEach();

const state = '/w/demo';
const records = '/w/demo-records';
const filed = 'nav/ideas/010-draft/2031-04-05-first-note.md';
const written = '# First note\n\n## Idea\n\nOne.\n\n## Why not now\n\nTwo.\n\n## When it is a go\n';
const block =
  '```json puni-data\n{\n  "schema": "puni.idea/2",\n  "asked": "Keep the first note until the nodes are rebuilt weekly.",\n  "due": "2031-07-01",\n  "conditions": [\n    {\n      "id": "c1",\n      "text": "Nodes are rebuilt weekly."\n    }\n  ]\n}\n```\n';

const pair: PuniMemoryTree = {
  [`${state}/puni.json`]: formatRegistry('system-state', fixtureRemotes, ideaRulesVersion),
  [`${records}/AGENTS.md`]: '# records\n',
};

const request: PuniIdeaAddRequest = {
  kind: 'navigator idea add',
  title: 'First note',
  topics: 'ops,k3s',
  summary: 'The first one.',
  asked: 'Keep the first note until the nodes are rebuilt weekly.',
  due: '2031-07-01',
  conditions: ['Nodes are rebuilt weekly.'],
};

function open(
  tree: PuniMemoryTree = pair,
  options: PuniMemoryHostOptions = { heads: { [state]: 'abc1234' } },
) {
  const host = createMemoryHost(tree, options);
  const container = track(
    DiBag.createBuilder()
      .withInstalledModules([checkoutModule, recordsModule, navigatorIdeaModule])
      .withServices(host.services)
      .buildContainer(),
  );
  const run = (changes: Partial<PuniIdeaAddRequest> = {}, cwd = state) =>
    runTestCliCommand(
      {
        commands: ideaCommandBindings,
        services: container.resolve('navigatorIdeaServices'),
      },
      'navigator idea add',
      { ...request, ...changes },
      cwd,
    );
  const due = (on?: string, json = false) =>
    runTestCliCommand(
      {
        commands: ideaCommandBindings,
        services: container.resolve('navigatorIdeaServices'),
      },
      'navigator idea due',
      { kind: 'navigator idea due', on, json },
      state,
    );
  return { host, run, due };
}

describe('[p20] navigator idea add', () => {
  test('files an idea with its due day and go conditions as its data block, and prints its path', async () => {
    const { host, run } = open({ ...pair, [`${state}/idea.md`]: written });
    expect(await run({ bodyFile: 'idea.md' })).toEqual({
      code: 0,
      stdout: `${filed}\n`,
      stderr: '',
    });
    expect(host.nodes.get(`${records}/${filed}`)).toBe(
      `---\npuni-doc-type: record\nkind: idea\ntitle: First note\nstatus: 010-draft\nprev-status: none\nstatus-changed-at: 2031-04-05T23:30:00Z\nstatus-changed-by: h_test/u_test/w_none/h_none/m_none/e_none\ncreated-at: 2031-04-05T23:30:00Z\ncreated-by: h_test/u_test/w_none/h_none/m_none/e_none\nupdated-at: 2031-04-05T23:30:00Z\nupdated-by: h_test/u_test/w_none/h_none/m_none/e_none\ncommit: abc1234\ntopics: ops, k3s\nsummary: The first one.\n---\n\n${written}\n${block}`,
    );
  });

  test('the body file is found from the directory the command started in', async () => {
    const { host, run } = open({ ...pair, [`${state}/notes/body.md`]: written });
    expect((await run({ bodyFile: 'body.md' }, `${state}/notes`)).code).toBe(0);
    expect(host.nodes.get(`${records}/${filed}`)).toEndWith(`${written}\n${block}`);
  });

  test('an idea that does not say what it is or why not now is refused with exit 2, filing nothing', async () => {
    const { host, run } = open();
    expect(await run()).toEqual({
      code: 2,
      stdout: '',
      stderr:
        'error: body has an empty "## Idea" section; has an empty "## Why not now" section; write each section, pass the body with --body-file, and name --asked, --due and --condition\n',
    });
    expect(host.nodes.has(`${records}/${filed}`)).toBe(false);
  });

  test('a due day that is no calendar date is refused, filing nothing', async () => {
    const { host, run } = open({ ...pair, [`${state}/idea.md`]: written });
    const { code, stderr } = await run({ bodyFile: 'idea.md', due: '2031-02-30' });
    expect(code).toBe(2);
    expect(stderr).toContain('a YYYY-MM-DD calendar date');
    expect(host.nodes.has(`${records}/${filed}`)).toBe(false);
  });

  test('bad topics are refused with one error line and exit 2, filing nothing', async () => {
    const { host, run } = open({ ...pair, [`${state}/idea.md`]: written });
    expect(await run({ topics: 'Ops', bodyFile: 'idea.md' })).toEqual({
      code: 2,
      stdout: '',
      stderr:
        'error: topics has invalid entries ["Ops"]; expected 1 to 5 comma-separated topics, each lower-case letters and digits joined by single hyphens, no duplicates\n',
    });
    expect(host.nodes.has(`${records}/${filed}`)).toBe(false);
  });

  test('an idea is refused where puni.json pins a rules version before ideas', async () => {
    const earlier = {
      ...pair,
      [`${state}/puni.json`]: formatRegistry('system-state', fixtureRemotes, ideaRulesVersion - 1),
      [`${state}/idea.md`]: written,
    };
    const { code, stderr } = await open(earlier).run({ bodyFile: 'idea.md' });
    expect(code).toBe(2);
    expect(stderr).toContain('fix: run puni burokrat repo upgrade');
  });
});

describe('[p20] navigator idea due', () => {
  test('lists a waiting idea from its due day on, with its go conditions', async () => {
    const { run, due } = open({ ...pair, [`${state}/idea.md`]: written });
    expect((await run({ bodyFile: 'idea.md' })).code).toBe(0);
    expect(await due('2031-06-30')).toEqual({ code: 0, stdout: 'no ideas due\n', stderr: '' });
    expect(await due('2031-07-01')).toEqual({
      code: 0,
      stdout: `2031-07-01 ${filed} First note\n  asked: Keep the first note until the nodes are rebuilt weekly.\n  c1: Nodes are rebuilt weekly.\n`,
      stderr: '',
    });
    expect(JSON.parse((await due('2031-08-01', true)).stdout)).toEqual([
      {
        path: filed,
        title: 'First note',
        topics: ['ops', 'k3s'],
        asked: 'Keep the first note until the nodes are rebuilt weekly.',
        due: '2031-07-01',
        conditions: [{ id: 'c1', text: 'Nodes are rebuilt weekly.' }],
      },
    ]);
  });

  test('an idea filed before ideas held a due day is due at once; one taken up or superseded is not', async () => {
    const legacy = 'nav/ideas/010-draft/2031-04-01-old.md';
    const taken = 'nav/ideas/020-confirmed/2031-04-01-taken.md';
    const replaced = 'nav/ideas/010-draft/2031-04-01-replaced.md';
    const front = (title: string, extra = '') =>
      `---\nkind: idea\ntitle: ${title}\nstatus: 010-draft\n${extra}---\n\n## Idea\n\nx\n`;
    const { due } = open({
      ...pair,
      [`${records}/${legacy}`]: front('Old'),
      [`${records}/${taken}`]: front('Taken'),
      [`${records}/${replaced}`]: front('Replaced', `superseded-by: ${legacy}\n`),
    });
    expect(await due('2031-04-02')).toEqual({
      code: 0,
      stdout: `no-due-day ${legacy} Old\n`,
      stderr: '',
    });
  });

  test('a day that is no calendar date is refused', async () => {
    const { code, stderr } = await open().due('2031-13-01');
    expect([code, stderr]).toEqual([
      2,
      'error: --on 2031-13-01 is not a YYYY-MM-DD calendar date\n',
    ]);
  });
});
