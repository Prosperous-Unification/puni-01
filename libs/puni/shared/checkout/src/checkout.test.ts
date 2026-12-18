import { describe, expect, test } from 'bun:test';
import {
  closeAfterEach,
  fixtureRemotes,
  type PuniMemoryTree,
  createMemoryHost,
} from '@puni-monorepo/shared-testing';
import { DiBag } from 'di-bag';
import {
  PuniCheckoutPathRefused,
  PuniCheckoutUnlistable,
  PuniFileUnreadable,
  PuniHeadCommitUnreadable,
  PuniRegistryInvalid,
  PuniStagedTextUnreadable,
} from './failures';
import type { PuniCheckoutFilesResource, PuniProjectScopeResource } from './contract';
import { checkoutModule } from './module';
import { type PuniCheckScope, repositoryScope } from './ownership';
import { formatRegistry } from './registry';

const track = closeAfterEach();

function openHost(tree: PuniMemoryTree, options: Parameters<typeof createMemoryHost>[1] = {}) {
  const host = createMemoryHost(tree, options);
  const container = track(
    DiBag.createBuilder()
      .withInstalledModules([checkoutModule])
      .withServices(host.services)
      .buildContainer(),
  );
  return { host, container };
}

type Files = ReturnType<PuniCheckoutFilesResource['open']>;
type Projects = PuniProjectScopeResource;

function caught(run: () => unknown): unknown {
  try {
    run();
  } catch (failure) {
    return failure;
  }
  throw new Error('nothing was thrown');
}

const registry = formatRegistry('system-state', fixtureRemotes, 1);

describe('[p10] [smoke] checkoutRegistry over a memory file system', () => {
  test('an invalid puni.json is RegistryInvalid carrying its rule, path and cause', () => {
    const { container } = openHost({ '/r/puni.json': '{ not json' });
    const failure = caught(() => container.resolve('checkoutRegistry').locate('/r/a'));
    expect(failure).toBeInstanceOf(PuniRegistryInvalid);
    if (!(failure instanceof PuniRegistryInvalid)) return;
    expect(failure._tag).toBe('puni/shared-checkout/RegistryInvalid');
    expect([failure.details.rule, failure.details.path]).toEqual([
      'repository.config',
      'puni.json',
    ]);
    expect(failure.message).toStartWith('/r/puni.json is not valid JSON: ');
    expect(failure.cause).toBeInstanceOf(SyntaxError);
  });

  test('a valid puni.json is found from below as its declared type', () => {
    const { container } = openHost({ '/r/puni.json': registry, '/r/a/b.md': 'x' });
    expect(container.resolve('checkoutRegistry').locate('/r/a').type).toBe('system-state');
  });

  test('a puni.json that cannot be read is FileUnreadable naming it, its cause kept', () => {
    const { container } = openHost({ '/r/puni.json': registry });
    const cause = new Error('EACCES: permission denied');
    const fileSystem = container.resolve('fileSystem');
    const unreadable = DiBag.createBuilder()
      .withInstalledModules([checkoutModule])
      .withServices({
        fileSystem: () => ({
          ...fileSystem,
          readText: () => {
            throw cause;
          },
        }),
        git: () => container.resolve('git'),
      })
      .buildContainer();
    track(unreadable);
    const failure = caught(() => unreadable.resolve('checkoutRegistry').locate('/r'));
    expect(failure).toBeInstanceOf(PuniFileUnreadable);
    expect(failure).toMatchObject({
      message: 'cannot read /r/puni.json: EACCES: permission denied',
      details: { path: '/r/puni.json' },
      cause,
    });
  });
});

describe('[p10] [smoke] checkoutFiles over a memory file system', () => {
  const tree: PuniMemoryTree = {
    '/r/project.json': '{"name":"workspace"}',
    '/r/README.md': 'r',
    '/r/CLAUDE.md': { symlink: 'README.md' },
    '/r/libs/two/project.json': '{"name":"two"}',
    '/r/libs/two/a.md': 'a',
    '/r/libs/two/inner/project.json': '{"name":"inner"}',
    '/r/libs/two/inner/b.md': 'b',
  };

  test('a project scope lists only the regular files it owns, sorted', () => {
    const { container } = openHost(tree);
    const files = container.resolve('checkoutFiles').open('/r', 'system-state');
    const projects = container.resolve('checkoutProjectScope').list(files);
    const two = projects.find((project) => project.name === 'two');
    if (two === undefined) throw new Error('two is not a project');
    const scope: PuniCheckScope = { kind: 'project', project: two, projects };
    expect(files.listVisible(scope)).toEqual(['libs/two/a.md', 'libs/two/project.json']);
    expect(files.listVisibleEntries()).toContainEqual({ path: 'CLAUDE.md', kind: 'symlink' });
  });

  test('finds the owner of each file once, however many project scopes list it', () => {
    const { container } = openHost(tree);
    const files = container.resolve('checkoutFiles').open('/r', 'system-state');
    const listed = container.resolve('checkoutProjectScope').list(files);
    let scans = 0;
    const projects = new Proxy(listed, {
      get(target, key, receiver) {
        if (key === Symbol.iterator) scans += 1;
        return Reflect.get(target, key, receiver) as unknown;
      },
    });
    for (const project of listed) files.listVisible({ kind: 'project', project, projects });
    expect(scans).toBe(files.listVisibleEntries().length);
  });

  test('a scope lists the index entries it owns, a symlink with its target, a gitlink', () => {
    const { container } = openHost(
      { ...tree, '/r/libs/two/vendor': { directory: true } },
      { gitlinks: ['/r/libs/two/vendor'] },
    );
    const files = container.resolve('checkoutFiles').open('/r', 'system-state');
    const projects = container.resolve('checkoutProjectScope').list(files);
    const two = projects.find((project) => project.name === 'two');
    if (two === undefined) throw new Error('two is not a project');
    expect(files.listIndexEntries({ kind: 'project', project: two, projects })).toEqual([
      { path: 'libs/two/a.md', kind: 'file' },
      { path: 'libs/two/project.json', kind: 'file' },
      { path: 'libs/two/vendor', kind: 'gitlink' },
    ]);
    expect(files.listIndexEntries(repositoryScope)).toContainEqual({
      path: 'CLAUDE.md',
      kind: 'symlink',
      target: 'README.md',
    });
  });

  test.each(['../outside.md', '/etc/hostname', 'a/../../x'])('the path %s is refused', (path) => {
    const files = openHost(tree).container.resolve('checkoutFiles').open('/r', 'system-state');
    expect(caught(() => files.readText(path))).toBeInstanceOf(PuniCheckoutPathRefused);
  });

  test('a system-state checkout writes puni.json and AGENTS.md, which its rules pin governs', () => {
    const { host, container } = openHost(tree);
    const files = container.resolve('checkoutFiles').open('/r', 'system-state');
    files.write('puni.json', 'pinned');
    files.write('./AGENTS.md', 'rules');
    expect([host.nodes.get('/r/puni.json'), host.nodes.get('/r/AGENTS.md')]).toEqual([
      'pinned',
      'rules',
    ]);
  });

  test('a system-state checkout writes README.md, for the type raising its pin declares', () => {
    const { host, container } = openHost(tree);
    container.resolve('checkoutFiles').open('/r', 'system-state').write('README.md', 'declared');
    expect(host.nodes.get('/r/README.md')).toBe('declared');
  });

  test.each([
    'docs/AGENTS.md',
    'docs/README.md',
    'wiki/index/index.md',
    'nav/plans/2031-04-05-a.md',
  ])('a system-state checkout writes nothing else: %s is refused', (path) => {
    const { host, container } = openHost(tree);
    const files = container.resolve('checkoutFiles').open('/r', 'system-state');
    expect(
      caught(() => {
        files.write(path, 'overwritten');
      }),
    ).toMatchObject({
      message: `${path}: is not puni.json, AGENTS.md or README.md, the only place a system-state checkout writes`,
    });
    expect(host.nodes.get('/r/README.md')).toBe('r');
    expect(host.nodes.has(`/r/${path}`)).toBe(false);
  });

  test.each([
    ['nav/plans/2031-04-05-a.md', true],
    ['bur/archive/2031-04-05-a.md', true],
    ['bur/findings/2031-04-05-a.md', true],
    ['bur/assessment-reviews/2031-04-05-a.md', true],
    ['nav/plans/030-in-progress/2031-04-05-a.md', true],
    ['nav/plans/deep/2031-04-05-a.md', false],
    ['nav/plans', false],
    ['nav/other/a.md', false],
    ['dash/ops/nodes.json', false],
    ['wiki/index/index.md', false],
    ['AGENTS.md', true],
    ['nav/AGENTS.md', false],
  ] as const)('a records checkout writes %s: %p', (path, allowed) => {
    const { host, container } = openHost({ '/r/AGENTS.md': 'a' });
    const files = container.resolve('checkoutFiles').open('/r', 'system-records');
    const write = () => {
      files.write(path, 'written');
    };
    if (allowed) {
      write();
      expect(host.nodes.get(`/r/${path}`)).toBe('written');
      return;
    }
    expect(caught(write)).toMatchObject({
      message: `${path}: is not AGENTS.md or directly inside a kind directory or that of one of its statuses (nav/plans, nav/research, nav/ideas, bur/adr, bur/assessments, bur/findings, bur/assessment-reviews, bur/archive), the only place a system-records checkout writes`,
    });
    expect(host.nodes.get(`/r/${path}`)).toBeUndefined();
  });

  test('the HEAD commit is read from git; none is the repository.git defect', () => {
    const { container } = openHost(tree, { heads: { '/r': 'abc1234' } });
    const checkoutFiles = container.resolve('checkoutFiles');
    expect(checkoutFiles.open('/r', 'system-state').readHeadCommit()).toBe('abc1234');
    expect(checkoutFiles.open('/r', 'system-state').root).toBe('/r');
    const failure = caught(() =>
      openHost(tree).container.resolve('checkoutFiles').open('/r', 'system-state').readHeadCommit(),
    );
    expect(failure).toBeInstanceOf(PuniHeadCommitUnreadable);
    expect(failure).toMatchObject({
      message: 'the HEAD commit of /r cannot be read: /r has no commit',
      details: { rule: 'repository.git', path: '.' },
    });
  });

  test('a checkout asks git once; a new checkout sees later files', () => {
    const { host, container } = openHost(tree);
    const checkoutFiles = container.resolve('checkoutFiles');
    const files = checkoutFiles.open('/r', 'system-state');
    const before = files.listVisible({ kind: 'repository' });
    host.nodes.set('/r/later.md', 'later');
    expect(files.listVisible({ kind: 'repository' })).toEqual(before);
    expect(checkoutFiles.open('/r', 'system-state').listVisible({ kind: 'repository' })).toContain(
      'later.md',
    );
  });

  test.each([
    ['listVisible', (files: Files) => files.listVisible(repositoryScope)],
    ['listVisibleEntries', (files: Files) => files.listVisibleEntries()],
    ['listIndexEntries', (files: Files) => files.listIndexEntries(repositoryScope)],
    ['the project listing', (files: Files, projects: Projects) => projects.list(files)],
  ] as const)('a git failure makes %s throw the one repository.git defect', (_name, list) => {
    const { container } = openHost(tree, { gitFailure: 'git exploded' });
    const files = container.resolve('checkoutFiles').open('/r', 'system-state');
    const failure = caught(() => list(files, container.resolve('checkoutProjectScope')));
    expect(failure).toBeInstanceOf(PuniCheckoutUnlistable);
    expect(failure).toMatchObject({
      message: 'git exploded',
      details: { rule: 'repository.git', path: '.' },
    });
  });

  test('a file that cannot be read is FileUnreadable naming its repository path', () => {
    const files = openHost({ '/r/docs': { directory: true } })
      .container.resolve('checkoutFiles')
      .open('/r', 'system-state');
    const failure = caught(() => files.readText('docs'));
    expect(failure).toBeInstanceOf(PuniFileUnreadable);
    expect(failure).toMatchObject({ message: 'cannot read docs: EISDIR: /r/docs' });
  });

  test('a path below a file is absent, and exists never throws', () => {
    const files = openHost(tree).container.resolve('checkoutFiles').open('/r', 'system-state');
    expect(files.describe('README.md/below')).toBe('absent');
    expect(files.exists('README.md/below')).toBe(false);
    expect(files.exists('CLAUDE.md')).toBe(true);
  });
});

describe('[p10] [smoke] the staged view of a checkout', () => {
  test('lists and reads what the index holds, and writes nothing', () => {
    const { container } = openHost(
      { '/r/a.md': 'working tree', '/r/b.md': 'untracked' },
      { staged: { '/r/a.md': 'index' }, untracked: ['/r/b.md'] },
    );
    const staged = container.resolve('checkoutFiles').openStaged('/r');
    expect(staged.listVisible(repositoryScope)).toEqual(['a.md']);
    expect(staged.listIndexEntries(repositoryScope)).toEqual([]);
    expect(staged.readText('a.md')).toBe('index');
    expect(caught(() => staged.readText('b.md'))).toBeInstanceOf(PuniStagedTextUnreadable);
    expect(
      caught(() => {
        staged.write('nav/plans/2031-04-05-a.md', 'x');
      }),
    ).toBeInstanceOf(PuniCheckoutPathRefused);
    expect(caught(() => staged.createFile('wiki/index/local.md', 'x'))).toBeInstanceOf(
      PuniCheckoutPathRefused,
    );
  });
});

describe('[p10] [smoke] the committed view of a checkout', () => {
  const finding = 'bur/findings/020-confirmed/2026-11-22-a-finding.md';
  const [first, second] = ['a1'.repeat(20), 'b2'.repeat(20)];
  const listed = (
    hash: string,
    parents: readonly string[],
    changes: Record<string, string | null>,
  ) => ({
    hash,
    parents,
    committedAt: new Date('2026-11-22T12:00:00Z'),
    message: 'records\n',
    changes,
  });
  const openCommittedView = (commit: string) =>
    openHost(
      { [`/r/${finding}`]: 'working tree', '/r/untracked.md': 'untracked' },
      {
        untracked: ['/r/untracked.md'],
        commitHistory: {
          '/r': {
            'refs/remotes/origin/main': [
              listed(second, [first], { 'nav/old.md': null, 'nav/new.md': 'new' }),
              listed(first, [], { [finding]: 'committed', 'nav/old.md': 'old' }),
            ],
          },
        },
      },
    )
      .container.resolve('checkoutFiles')
      .openCommitted('/r', 'system-records', commit);

  test('lists and reads what the commit holds, not the working tree, and writes nothing', () => {
    const committed = openCommittedView(second);
    expect(committed.listVisible(repositoryScope)).toEqual([finding, 'nav/new.md']);
    expect(committed.readText(finding)).toBe('committed');
    expect(caught(() => committed.readText('nav/old.md'))).toBeInstanceOf(PuniFileUnreadable);
    expect(caught(() => committed.readText('untracked.md'))).toBeInstanceOf(PuniFileUnreadable);
    expect([committed.describe('bur'), committed.describe('untracked.md')]).toEqual([
      'directory',
      'absent',
    ]);
    expect(committed.isShown('nav')).toBe(true);
    expect(committed.readHeadCommit()).toBe(second);
    expect(committed.listIndexEntries(repositoryScope)).toEqual([]);
    expect(
      caught(() => {
        committed.write(finding, 'x');
      }),
    ).toBeInstanceOf(PuniCheckoutPathRefused);
    expect(caught(() => committed.createFile(finding, 'x'))).toBeInstanceOf(
      PuniCheckoutPathRefused,
    );
  });

  test('an earlier commit is viewed as it was committed', () => {
    expect(openCommittedView(first).listVisible(repositoryScope)).toEqual([finding, 'nav/old.md']);
  });
});
