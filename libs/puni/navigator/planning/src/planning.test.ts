import { beforeEach, describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { checkoutModule, formatRegistry } from '@puni-monorepo/shared-checkout';
import { planningModule, planSettings } from '@puni-monorepo/shared-planning';
import { PuniCallDefective, PuniCallRefused } from '@puni-monorepo/shared-service';
import {
  closeAfterEach,
  fixtureRemotes,
  nodeHostModule,
  removeScratchDirectoriesAfterEach,
  runGit,
  testEnv,
  writeRepositoryFile,
} from '@puni-monorepo/shared-testing';
import { sha256 } from '@puni-monorepo/shared-workflow';
import { DiBag } from 'di-bag';
import { navigatorPlanningModule } from './module';

const track = closeAfterEach();
const scratch = removeScratchDirectoriesAfterEach();
const commit = ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--no-gpg-sign'];
let parent = '';
let state = '';

beforeEach(() => {
  parent = scratch.createDirectory('puni-planning-');
  state = join(parent, 'demo');
  mkdirSync(join(parent, 'demo-records'));
  for (const name of ['demo', 'demo-records']) {
    const root = join(parent, name);
    const remote = join(parent, `${name}.git`);
    const registry = formatRegistry('system-state', fixtureRemotes, 6);
    writeRepositoryFile(root, name === 'demo' ? 'puni.json' : 'AGENTS.md', registry);
    runGit(root, ['init', '-q', '-b', 'trunk']);
    runGit(root, ['add', '.']);
    runGit(root, [...commit, '-m', 'first', '-n']);
    runGit(parent, ['init', '-q', '--bare', '-b', 'trunk', remote]);
    const url = fixtureRemotes[name === 'demo' ? 'system-state' : 'system-records'];
    runGit(root, ['remote', 'add', 'origin', url]);
    runGit(root, ['config', `url.${remote}.insteadOf`, url]);
    runGit(root, ['push', '-q', 'origin', 'trunk']);
  }
});

/** The services, called from `root`. */
function open(root = state) {
  const container = track(
    DiBag.createBuilder()
      .withInstalledModules([
        nodeHostModule,
        checkoutModule,
        planningModule,
        navigatorPlanningModule,
      ])
      .buildContainer(),
  );
  const services = container.resolve('navigatorPlanningServices');
  const env = testEnv(root);
  return {
    pin: async (set?: string) =>
      (await services['navigator planning pin plan'].run({ input: { set }, env })).output,
    waivedBy: async (settings: string) =>
      (await services['navigator planning pin plan'].run({ input: { settings }, env })).output,
    look: services['navigator planning look'],
    env,
  };
}

test('a run is pinned to its commit, its tree and both repositories, and found there again', async () => {
  const { pin, look, env } = open();
  const pinned = await pin();
  expect(pinned.repositories).toEqual({
    state: {
      root: state,
      remote: 'origin',
      url: fixtureRemotes['system-state'],
      branch: 'trunk',
    },
    records: {
      root: join(parent, 'demo-records'),
      remote: 'origin',
      url: fixtureRemotes['system-records'],
      branch: 'trunk',
      destination: sha256(join(parent, 'demo-records.git')),
    },
  });
  const sources = [{ kind: 'file' as const, at: 'puni.json' }];
  const { repositories } = pinned;
  const input = { repositories, commit: pinned.commit, sources, branches: true };
  const { output } = await look.run({ input, env });
  expect(output).toEqual({ head: pinned.commit, tree: pinned.tree, missing: [] });
});

test('a run is pinned to the repository it is asked about, though a hook set GIT_DIR to another', async () => {
  const expected = (await open().pin()).commit;
  const other = join(parent, 'other');
  writeRepositoryFile(other, 'other.txt', 'other\n');
  runGit(other, ['init', '-q', '-b', 'trunk']);
  runGit(other, ['add', '.']);
  runGit(other, [...commit, '-m', 'other', '-n']);
  process.env['GIT_DIR'] = join(other, '.git');
  try {
    expect((await open().pin()).commit).toBe(expected);
  } finally {
    delete process.env['GIT_DIR'];
  }
});

test('a run is pinned with the settings it is given', async () => {
  const { commit: pinned, settings } = await open().pin('{"leaf":{"maxDays":3}}');
  expect(pinned).toBe((await open().pin()).commit);
  expect(settings.values).toEqual({ ...planSettings.defaults, leaf: { maxDays: 3 } });
});

test('pinning names what was asked wrongly apart from what is defective', async () => {
  await rejects(open().pin('{"tea":1}'), PuniCallRefused);
  await rejects(open(parent).pin(), PuniCallDefective);
  runGit(state, ['remote', 'remove', 'origin']);
  await rejects(open().pin(), PuniCallDefective);
});

describe('the records repository must be the registered one, by its configured URL:', () => {
  const configure = (url: string) => {
    const records = join(parent, 'demo-records');
    runGit(records, ['remote', 'set-url', 'origin', url]);
    runGit(records, ['config', `url.${join(parent, 'demo-records.git')}.insteadOf`, url]);
  };
  const login = ['me', 'hush'].join(':');

  test.each([
    'https://github.com/acme/demo-records.git',
    'https://GitHub.com/Acme/Demo-Records/',
    `https://${login}@github.com/acme/demo-records`,
    'ssh://git@github.com/acme/demo-records.git',
    'git@github.com:acme/demo-records.git',
    'https://github.com:443/acme/demo-records',
    'https://www.github.com/acme/demo-records.git',
    'ssh://git@github.com:22/acme/demo-records',
    'git+ssh://git@github.com/acme/demo-records.git',
    'ssh://git@ssh.github.com:443/acme/demo-records.git',
    'github.com:acme/demo-records.git',
  ])('%s is', async (url) => {
    configure(url);
    expect((await open().pin()).repositories.records.url).toBe(fixtureRemotes['system-records']);
  });

  test.each([
    `https://${login}@github.com/fork/demo-records`,
    'https://example.invalid/acme/demo-records',
    'git@github.com:acme/demo-records-2.git',
    'https://github.com/acme/demo-records/more',
    '/acme/demo-records',
    'https://github.com:8443/acme/demo-records',
    'ssh://git@github.com:443/acme/demo-records',
    'ssh://git@ssh.github.com/acme/demo-records',
    'work:acme/demo-records',
  ])('%s is not', async (url) => {
    configure(url);
    await rejects(
      open().pin(),
      (caught) =>
        caught instanceof PuniCallRefused &&
        caught.message.includes('is not https://github.com/acme/demo-records,') &&
        caught.message.includes('url.<alias>.insteadOf') &&
        !caught.message.includes('hush'),
    );
  });
});

test('the state repository must be the registered one too, by its configured URL', async () => {
  const foreign = 'https://example.invalid/acme/demo';
  runGit(state, ['remote', 'set-url', 'origin', foreign]);
  runGit(state, ['config', `url.${join(parent, 'demo.git')}.insteadOf`, foreign]);
  await rejects(
    open().pin(),
    (caught) =>
      caught instanceof PuniCallRefused &&
      caught.message.includes(
        `is not ${fixtureRemotes['system-state']}, the system-state repository puni.json registers`,
      ),
  );
});

test('a waiver counts only from a file the default branch of the state remote holds', async () => {
  const settings = 'puni-planning/plan/ours.json';
  writeRepositoryFile(state, settings, '{"acceptance":"waived"}');
  runGit(state, ['add', settings]);
  runGit(state, [...commit, '-m', 'waive', '-n']);
  const { waivedBy } = open();
  const head = (await open().pin()).commit;
  const refused = (caught: unknown) =>
    caught instanceof PuniCallRefused &&
    caught.message.startsWith(`${settings} would waive acceptance`) &&
    caught.message.includes(head);
  await rejects(waivedBy(settings), refused);
  runGit(state, ['push', '-q', 'origin', 'trunk:elsewhere']);
  await rejects(waivedBy(settings), refused);
  runGit(state, ['push', '-q', 'origin', 'trunk']);
  expect((await waivedBy(settings)).settings.commit).toBe(head);

  writeRepositoryFile(state, 'README.md', 'Read me.\n');
  runGit(state, ['add', 'README.md']);
  runGit(state, [...commit, '-m', 'unrelated', '-n']);
  expect((await waivedBy(settings)).settings.commit).toBe((await open().pin()).commit);

  writeRepositoryFile(state, settings, '{"acceptance":"waived","leaf":{"maxDays":3}}');
  runGit(state, ['add', settings]);
  runGit(state, [...commit, '-m', 'change', '-n']);
  await rejects(waivedBy(settings), (caught) => caught instanceof PuniCallRefused);
});

test('a delegation counts only from a file the default branch of the state remote holds', async () => {
  const settings = 'puni-planning/plan/delegated.json';
  writeRepositoryFile(state, settings, '{"autonomy":{"mode":"delegate"}}');
  runGit(state, ['add', settings]);
  runGit(state, [...commit, '-m', 'delegate', '-n']);
  const { waivedBy } = open();
  await rejects(
    waivedBy(settings),
    (caught) =>
      caught instanceof PuniCallRefused &&
      caught.message.startsWith(`${settings} would delegate the owner's decisions`),
  );
  runGit(state, ['push', '-q', 'origin', 'trunk']);
  expect((await waivedBy(settings)).settings.values.autonomy).toEqual({ mode: 'delegate' });
});

test('a record is cited as the remote has it, not as the checkout does', async () => {
  const records = join(parent, 'demo-records');
  const there = 'nav/plans/2031-04-01-there.md';
  const here = 'nav/plans/2031-04-01-here.md';
  writeRepositoryFile(records, there, 'x');
  runGit(records, ['add', there]);
  runGit(records, [...commit, '-m', 'there', '-n']);
  runGit(records, ['push', '-q', 'origin', 'trunk']);
  runGit(records, ['reset', '-q', '--hard', 'HEAD~1']);
  writeRepositoryFile(records, here, 'x');
  const { pin, look, env } = open();
  const { repositories, commit: pinned } = await pin();
  const sources = [here, there, 'nav/plans'].map((at) => ({ kind: 'record' as const, at }));
  const run = (branch: string) => {
    const given = { ...repositories, records: { ...repositories.records, branch } };
    return look.run({ input: { repositories: given, commit: pinned, sources }, env });
  };
  expect((await run('trunk')).output.missing).toEqual([here, 'nav/plans']);
  await rejects(run('main'), PuniCallRefused);
});
