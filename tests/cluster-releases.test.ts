import { expect, test } from 'bun:test';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import {
  removeScratchDirectoriesAfterEach,
  writeRepositoryFile,
} from '@puni-monorepo/shared-testing';

const scratch = removeScratchDirectoriesAfterEach();
const repository = new URL('../', import.meta.url).pathname;
const releases = 'infra/cluster/releases';

function git(root: string, args: readonly string[]) {
  const child = Bun.spawnSync(['git', '-C', root, ...args], { stdout: 'pipe', stderr: 'pipe' });
  return { exitCode: child.exitCode, text: child.stdout.toString().trim() };
}

/** The committer's date of a commit of `main`; `undefined` for any other commit. */
function dateOnMain(root: string, main: string, commit: string): Date | undefined {
  const tip = git(root, ['rev-parse', '--verify', '--quiet', `${main}^{commit}`]);
  if (tip.exitCode !== 0) throw new Error(`${root} has no ${main} to find a release's commit on`);
  if (git(root, ['merge-base', '--is-ancestor', commit, tip.text]).exitCode !== 0) return undefined;
  return new Date(git(root, ['show', '--no-patch', '--format=%cI', commit]).text);
}

/**
 * What is wrong with each release file of the checkout at `root`. There is no directory of them
 * until the first release; a file there that is no release is refused, or nothing would judge it.
 */
async function releaseProblems(root: string, main: string): Promise<string[]> {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its library exists
  const { readReleaseFile, versionOf } = await import('@puni-monorepo/shared-releases');
  if (!existsSync(join(root, releases))) return [];
  const paths = [...new Bun.Glob('**/*').scanSync({ cwd: join(root, releases), dot: true })].sort();
  return paths.flatMap((path) => {
    const directory = /^(prod|platform)\/[a-z][a-z0-9-]*\.json$/u.exec(path)?.[1];
    if (directory === undefined) {
      return [`${path} is no release: one is prod/APP.json or platform/UNIT.json`];
    }
    const text = readFileSync(join(root, releases, path), 'utf8');
    const read = readReleaseFile(directory === 'prod' ? 'app' : 'platform', text);
    if (read.problem !== undefined) return [`${path}: ${read.problem}`];
    const { commit, version } = read.value;
    const committedAt = dateOnMain(root, main, commit);
    if (committedAt === undefined) {
      return [`${path}: the commit ${commit} is not on ${main}; only what was merged is released`];
    }
    const own = versionOf({ id: commit, committedAt });
    return version === own
      ? []
      : [`${path}: the version ${version} is another commit's; that of ${commit} is ${own}`];
  });
}

/** A repository with two commits on main and one beside it. */
function createReleasedRepository() {
  const root = scratch.createDirectory('puni-releases-');
  const run = (args: readonly string[], date = ''): string => {
    // Neither the hooks nor the settings of whoever runs the test.
    const own = ['core.hooksPath=/dev/null', 'user.name=test', 'user.email=test@example.com'];
    const child = Bun.spawnSync(['git', ...own.flatMap((value) => ['-c', value]), ...args], {
      cwd: root,
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
        ...(date === '' ? {} : { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }),
      },
      stderr: 'pipe',
    });
    if (child.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${child.stderr.toString()}`);
    return child.stdout.toString().trim();
  };
  const commitAt = (date: string): string => {
    run(['commit', '--quiet', '--allow-empty', '-m', date], date);
    return run(['rev-parse', 'HEAD']);
  };
  run(['init', '--quiet', '--initial-branch=main']);
  const earlier = commitAt('2026-12-13T12:00:00Z');
  const released = commitAt('2026-12-14T23:30:00-05:00');
  run(['checkout', '--quiet', '-b', 'topic', earlier]);
  const beside = commitAt('2026-12-14T12:00:00Z');
  return { root, earlier, released, beside };
}

const digest = `sha256:${'a'.repeat(64)}`;

test('[p20] a release file off main, malformed or with the version of another commit is refused', async () => {
  const { root, earlier, released, beside } = createReleasedRepository();
  const judge = async (path: string, release: object | string) => {
    const text = typeof release === 'string' ? release : JSON.stringify(release);
    writeRepositoryFile(root, `${releases}/${path}`, text);
    const problems = await releaseProblems(root, 'main');
    rmSync(join(root, releases), { recursive: true });
    return problems;
  };
  const version = `2026.12.15-${released.slice(0, 8)}`;
  const release = { commit: released, version, digest };
  const replaced = { version: `2026.12.13-${earlier.slice(0, 8)}`, commit: earlier };
  const approval = { app: 'canary', ...release, replaces: replaced, at: '2026-12-15T10:00:00Z' };

  expect(await judge('prod/canary.json', release)).toEqual([]);
  expect(await judge('prod/canary.json', { ...release, approval })).toEqual([]);
  expect(await judge('platform/ci.json', { commit: released, version })).toEqual([]);

  for (const [path, refused, problem] of [
    [
      'prod/canary.json',
      { ...release, commit: beside, version: `2026.12.14-${beside.slice(0, 8)}` },
      `prod/canary.json: the commit ${beside} is not on main`,
    ],
    [
      'platform/ci.json',
      { commit: 'b'.repeat(40), version },
      `platform/ci.json: the commit ${'b'.repeat(40)} is not on main`,
    ],
    [
      'prod/canary.json',
      { ...release, version: replaced.version },
      `the version ${replaced.version} is another commit's; that of ${released} is ${version}`,
    ],
    // The day in the committer's own zone, where the version takes UTC's.
    [
      'prod/canary.json',
      { ...release, version: `2026.12.14-${released.slice(0, 8)}` },
      `that of ${released} is ${version}`,
    ],
    ['prod/canary.json', { ...release, digest: 'sha256:abc' }, 'digest must be sha256: and 64'],
    ['prod/canary.json', { commit: released, version }, 'digest must be sha256: and 64'],
    ['prod/canary.json', { ...release, commit: released.slice(0, 8) }, 'commit must be a full'],
    ['prod/canary.json', { ...release, version: 'v1' }, 'version must be a version such as'],
    ['prod/canary.json', { ...release, image: 'canary' }, 'image must be removed'],
    ['prod/canary.json', { ...release, approval: 'yes' }, 'approval must be an object'],
    [
      'prod/canary.json',
      { ...release, approval: { ...approval, by: 'owner' } },
      'approval.by must be removed',
    ],
    ['prod/canary.json', '{', 'prod/canary.json: is not JSON'],
    ['platform/ci.json', release, 'digest must be removed'],
    ['stag/canary.json', release, 'stag/canary.json is no release'],
  ] as const) {
    const problems = await judge(path, refused);
    expect([problem, problems.length]).toEqual([problem, 1]);
    expect(problems[0]).toContain(problem);
  }
});

test('[p20] each committed release file is accepted', async () => {
  expect(await releaseProblems(repository, 'origin/main')).toEqual([]);
});
