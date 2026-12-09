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
const written =
  '# First note\n\n## Idea\n\nOne.\n\n## Why not now\n\nTwo.\n\n## When it is a go\n\nThree.\n';

const pair: PuniMemoryTree = {
  [`${state}/puni.json`]: formatRegistry('system-state', fixtureRemotes, ideaRulesVersion),
  [`${records}/AGENTS.md`]: '# records\n',
};

const request: PuniIdeaAddRequest = {
  kind: 'navigator idea add',
  title: 'First note',
  topics: 'ops,k3s',
  summary: 'The first one.',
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
  return { host, run };
}

describe('[p20] navigator idea add', () => {
  test('files an idea record against the state HEAD, prints its path and exits 0', async () => {
    const { host, run } = open({ ...pair, [`${state}/idea.md`]: written });
    expect(await run({ bodyFile: 'idea.md' })).toEqual({
      code: 0,
      stdout: `${filed}\n`,
      stderr: '',
    });
    expect(host.nodes.get(`${records}/${filed}`)).toBe(
      '---\npuni-doc-type: record\nkind: idea\ntitle: First note\nstatus: 010-draft\nprev-status: none\nstatus-changed-at: 2031-04-05T23:30:00Z\nstatus-changed-by: h_test/u_test/w_none/h_none/m_none/e_none\ncreated-at: 2031-04-05T23:30:00Z\ncreated-by: h_test/u_test/w_none/h_none/m_none/e_none\nupdated-at: 2031-04-05T23:30:00Z\nupdated-by: h_test/u_test/w_none/h_none/m_none/e_none\ncommit: abc1234\ntopics: ops, k3s\nsummary: The first one.\n---\n\n# First note\n\n## Idea\n\nOne.\n\n## Why not now\n\nTwo.\n\n## When it is a go\n\nThree.\n',
    );
  });

  test('the body file is found from the directory the command started in', async () => {
    const { host, run } = open({ ...pair, [`${state}/notes/body.md`]: written });
    expect((await run({ bodyFile: 'body.md' }, `${state}/notes`)).code).toBe(0);
    expect(host.nodes.get(`${records}/${filed}`)).toEndWith(`---\n\n${written}`);
  });

  test('an idea that leaves a section empty, as the default body does, is refused with exit 2, filing nothing', async () => {
    const { host, run } = open();
    expect(await run()).toEqual({
      code: 2,
      stdout: '',
      stderr:
        'error: body has an empty "## Idea" section; has an empty "## Why not now" section; has an empty "## When it is a go" section; write each section and pass the body with --body-file\n',
    });
    expect(host.nodes.has(`${records}/${filed}`)).toBe(false);
  });

  test('bad topics are refused with one error line and exit 2, filing nothing', async () => {
    const { host, run } = open();
    expect(await run({ topics: 'Ops' })).toEqual({
      code: 2,
      stdout: '',
      stderr:
        'error: topics has invalid entries ["Ops"]; expected 1 to 5 comma-separated topics, each lower-case letters and digits joined by single hyphens, no duplicates\n',
    });
    expect(host.nodes.has(`${records}/${filed}`)).toBe(false);
  });

  test('an existing record is refused with exit 2 and kept', async () => {
    const { host, run } = open({ ...pair, [`${records}/${filed}`]: 'kept' });
    expect(await run()).toEqual({
      code: 2,
      stdout: '',
      stderr: `error: ${filed} already exists in the records repository; a record is never overwritten, so give another title or wait a day\n`,
    });
    expect(host.nodes.get(`${records}/${filed}`)).toBe('kept');
  });

  test('a state repository with no commit is defective: one error line, exit 1', async () => {
    expect(await open(pair, {}).run()).toEqual({
      code: 1,
      stdout: '',
      stderr: `error: the HEAD commit of ${state} cannot be read: ${state} has no commit; fix: commit in ${state} so that HEAD names a commit, then rerun\n`,
    });
  });
});
