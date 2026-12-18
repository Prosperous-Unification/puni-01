import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readReleaseFile } from '@puni-monorepo/shared-releases';
import {
  nodeHostModule,
  PuniFixtureGitFailed,
  type PuniTestCliCommandRun,
  runGit,
  runTestCliCommand,
} from '@puni-monorepo/shared-testing';
import { DiBag } from 'di-bag';
import { dashCiCommandBindings } from './group';
import { dashCiModule } from './module';

const identity = ['-c', 'user.name=t', '-c', 'user.email=t@t'];

/** `puni dash ci version` as the CLI runs it, through the host's own git; its opener closes it. */
export function openCiVersion() {
  const container = DiBag.createBuilder()
    .withInstalledModules([nodeHostModule, dashCiModule])
    .buildContainer();
  const tables = { commands: dashCiCommandBindings, services: container.resolve('dashCiServices') };
  return {
    versionAt: (root: string): Promise<PuniTestCliCommandRun> =>
      runTestCliCommand(tables, 'dash ci version', { kind: 'dash ci version' }, root),
    close: () => container.close(),
  };
}

/** Makes `root` a repository whose one commit, of `a.txt`, was made at `committedAt`; its full id. */
export function commitTree(root: string, committedAt: string): string {
  runGit(root, ['init', '--quiet']);
  writeFileSync(join(root, 'a.txt'), 'a\n');
  runGit(root, ['add', 'a.txt']);
  // `--date` sets the author's time only; the version reads the committer's.
  const args = [...identity, 'commit', '--quiet', '--date', committedAt, '-m', 'a'];
  const env = { ...process.env, GIT_COMMITTER_DATE: committedAt };
  const commit = Bun.spawnSync(['git', ...args], { cwd: root, env, stderr: 'pipe' });
  if (commit.exitCode !== 0) {
    throw new PuniFixtureGitFailed({ details: { args, stderr: commit.stderr.toString() } });
  }
  return Bun.spawnSync(['git', 'rev-parse', 'HEAD'], { cwd: root }).stdout.toString().trim();
}

/** Makes `root` a repository with no commit. */
export function initTree(root: string): void {
  runGit(root, ['init', '--quiet']);
}

/** Whether an app's release file may name `version` of `commit`. */
export function isReleasableVersion(version: string, commit: string): boolean {
  const release = { commit, version, digest: `sha256:${'0'.repeat(64)}` };
  return 'value' in readReleaseFile('app', JSON.stringify(release));
}
