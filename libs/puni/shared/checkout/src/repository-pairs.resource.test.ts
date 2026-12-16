import { afterAll, beforeEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  fixtureRemotes,
  nodeHostModule,
  removeScratchDirectoriesAfterEach,
  runGit,
  writeRepositoryFile,
} from '@puni-monorepo/shared-testing';
import { DiBag } from 'di-bag';
import * as checkout from './module';
import { formatRegistry } from './registry';
import { makeRegistryPair, type PuniFixtureRegistryPair } from './registry.test-host';

const scratchDirectories = removeScratchDirectoriesAfterEach();

let pair: PuniFixtureRegistryPair = { state: '', records: '' };

beforeEach(() => {
  pair = makeRegistryPair(scratchDirectories);
});

describe('[p20] the state and records checkouts of a pair', () => {
  function openContainer() {
    const { checkoutModule, repositoryPairsModule } = checkout;
    // The before-change proof loads this file on a revision without the repository-pairs module.
    expect(repositoryPairsModule).toBeDefined();
    return DiBag.createBuilder()
      .withInstalledModules([nodeHostModule, checkoutModule, repositoryPairsModule])
      .buildContainer();
  }

  let container: ReturnType<typeof openContainer> | undefined;
  const resolve = () => (container ??= openContainer());
  const pairs = () => resolve().resolve('repositoryPairs');
  const findState = () => resolve().resolve('checkoutRegistry').locate(pair.state);
  afterAll(async () => {
    await container?.close();
  });
  const real = (path: string) => realpathSync(path);

  function clone(root: string, origin?: string): void {
    mkdirSync(root, { recursive: true });
    runGit(root, ['init', '-q', '-b', 'main']);
    const identity = ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false'];
    runGit(root, [...identity, 'commit', '-q', '--allow-empty', '-m', 'first']);
    if (origin !== undefined) runGit(root, ['remote', 'add', 'origin', origin]);
  }

  function clonePair(origin: string | undefined = 'git@github.com:acme/demo-records.git'): void {
    clone(pair.state);
    clone(pair.records, origin);
  }

  const stateFrom = (cwd: string) => {
    const found = pairs().locateState(cwd);
    return found.kind === 'found'
      ? [found.state.root, found.enteredRecords?.root]
      : [found.kind, undefined];
  };

  test('each checkout, and a directory in it, leads to the state checkout', () => {
    clonePair();
    mkdirSync(join(pair.state, 'a/b'), { recursive: true });
    mkdirSync(join(pair.records, 'nav/plans'), { recursive: true });
    expect(stateFrom(join(pair.state, 'a/b'))).toEqual([real(pair.state), undefined]);
    for (const cwd of [pair.records, join(pair.records, 'nav/plans')]) {
      expect(stateFrom(cwd)).toEqual([real(pair.state), real(pair.records)]);
    }
    expect(pairs().locateRecords(findState())).toEqual({
      kind: 'found',
      records: { root: pair.records, gitDirectory: join(pair.records, '.git') },
    });
  });

  test('a Git checkout nested in either, or beside them, belongs to neither', () => {
    clonePair();
    const places = [
      join(pair.state, 'vendor/tool'),
      join(pair.records, 'dash/tool'),
      join(pair.state, '../tool'),
    ];
    for (const place of places) {
      clone(place, 'https://github.com/acme/tool');
      expect(stateFrom(place)).toEqual(['unregistered', undefined]);
    }
  });

  test('a link out of a governed checkout leads to the project it names', () => {
    clonePair();
    const project = scratchDirectories.createDirectory('puni-linked-project-');
    clone(project);
    symlinkSync(project, join(pair.state, 'link'));
    expect(pairs().locateState(join(pair.state, 'link'))).toEqual({
      kind: 'unregistered',
      root: real(project),
      registry: undefined,
      problems: [],
    });
  });

  test.each([
    ['another repository', 'https://github.com/acme/other'],
    ['no origin', undefined],
  ])('a checkout of %s in the place of the records is not the records', (_name, origin) => {
    clone(pair.state);
    clone(pair.records, origin);
    const problem = `origin of ${pair.records} is not ${fixtureRemotes['system-records']}`;
    const found = pairs().locateState(pair.records);
    expect(found).toMatchObject({ kind: 'unregistered', registry: undefined });
    expect('problems' in found ? found.problems.join() : '').toContain(problem);
    const looked = pairs().locateRecords(findState());
    expect('reason' in looked ? looked.reason : '').toContain(problem);
  });

  test('a directory in the place of the records that is no Git checkout is not the records', () => {
    clone(pair.state);
    expect(pairs().locateRecords(findState())).toEqual({
      kind: 'unusable',
      reason: `${pair.records} is not the root of a Git checkout`,
    });
  });

  test('absent records are named with where to clone them', () => {
    rmSync(pair.records, { recursive: true });
    const looked = pairs().locateRecords(findState());
    expect('reason' in looked ? looked.reason : '').toContain(
      `is not checked out at ${pair.records}`,
    );
  });

  test('a linked records worktree leads to the state beside its main checkout, sharing its git directory', () => {
    clonePair();
    const place = scratchDirectories.createDirectory('puni-records-worktree-');
    const worktree = join(place, 'run');
    runGit(pair.records, ['worktree', 'add', '-q', '-b', 'run', worktree]);
    const stranger = join(place, 'demo');
    clone(stranger);
    writeRepositoryFile(stranger, 'puni.json', formatRegistry('system-state', fixtureRemotes, 1));
    clone(join(place, 'demo-records'), fixtureRemotes['system-records']);
    const found = pairs().locateState(worktree);
    expect(found).toMatchObject({
      kind: 'found',
      state: { root: real(pair.state) },
      enteredRecords: { root: real(worktree), gitDirectory: join(real(pair.records), '.git') },
    });
  });

  test('a neighbour with an unreadable puni.json, or that the user cannot enter, stops nothing', () => {
    clonePair();
    const broken = join(pair.state, '../broken');
    clone(broken);
    writeFileSync(join(broken, 'puni.json'), '{');
    const hidden = join(pair.state, '../hidden');
    mkdirSync(hidden, { mode: 0o000 });
    try {
      expect(stateFrom(pair.records)).toEqual([real(pair.state), real(pair.records)]);
      rmSync(join(pair.state, 'puni.json'));
      const found = pairs().locateState(pair.records);
      expect('problems' in found ? found.problems : []).toEqual([
        expect.stringContaining(`${join(real(broken), 'puni.json')} is not valid JSON`),
      ]);
    } finally {
      chmodSync(hidden, 0o700);
    }
  });

  test('two state checkouts that register the same records are named, and neither is chosen', () => {
    clonePair();
    const twin = join(pair.state, '../twin');
    clone(twin);
    const remotes = { ...fixtureRemotes, 'system-state': 'https://github.com/acme/twin' };
    writeRepositoryFile(twin, 'puni.json', formatRegistry('system-state', remotes, 1));
    const found = pairs().locateState(pair.records);
    expect('problems' in found ? found.problems.join() : '').toContain('each register');
  });
});
