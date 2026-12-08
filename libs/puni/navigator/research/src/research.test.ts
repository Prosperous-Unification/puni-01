import { describe, expect, test } from 'bun:test';
import { checkoutModule, formatRegistry } from '@puni-monorepo/shared-checkout';
import { recordsModule } from '@puni-monorepo/shared-records';
import {
  closeAfterEach,
  runTestCliCommand,
  fixtureRemotes,
  type PuniMemoryHostOptions,
  type PuniMemoryTree,
  createMemoryHost,
} from '@puni-monorepo/shared-testing';
import { DiBag } from 'di-bag';
import type { PuniResearchAddRequest } from './contract';
import { researchCommandBindings } from './group';
import { navigatorResearchModule } from './module';

const track = closeAfterEach();

const state = '/w/demo';
const records = '/w/demo-records';
const filed = 'nav/research/2031-04-05-first-note.md';

const pair: PuniMemoryTree = {
  [`${state}/puni.json`]: formatRegistry('system-state', fixtureRemotes, 1),
  [`${records}/AGENTS.md`]: '# records\n',
};

const request: PuniResearchAddRequest = {
  kind: 'navigator research add',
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
      .withInstalledModules([checkoutModule, recordsModule, navigatorResearchModule])
      .withServices(host.services)
      .buildContainer(),
  );
  const run = (changes: Partial<PuniResearchAddRequest> = {}, cwd = state) =>
    runTestCliCommand(
      {
        commands: researchCommandBindings,
        services: container.resolve('navigatorResearchServices'),
      },
      'navigator research add',
      { ...request, ...changes },
      cwd,
    );
  return { host, run };
}

describe('[p20] navigator research add', () => {
  test('files a research record against the state HEAD, prints its path and exits 0', async () => {
    const { host, run } = open();
    expect(await run()).toEqual({ code: 0, stdout: `${filed}\n`, stderr: '' });
    expect(host.nodes.get(`${records}/${filed}`)).toBe(
      '---\npuni-doc-type: record\nkind: research\ntitle: First note\ndate: 2031-04-05\ncommit: abc1234\ntopics: ops, k3s\nsummary: The first one.\n---\n\n# First note\n',
    );
  });

  test('the body file, found from the directory the command started in, replaces the default', async () => {
    const { host, run } = open({ ...pair, [`${state}/notes/body.md`]: 'Found.\n' });
    expect((await run({ bodyFile: 'body.md' }, `${state}/notes`)).code).toBe(0);
    expect(host.nodes.get(`${records}/${filed}`)).toEndWith('---\n\nFound.\n');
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
