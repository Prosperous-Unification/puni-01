import type { PuniGit, PuniProcessRunner } from '@puni-monorepo/shared-ports';
import { versionOf } from '@puni-monorepo/shared-releases';
import type { PuniTreeVersions } from './contract';

export interface PuniTreeVersionsRequirements {
  readonly git: PuniGit;
  readonly processRunner: PuniProcessRunner;
}

/**
 * Ends the version of a tree whose files differ from its commit, untracked ones too, since a build
 * takes them. A release file's version has no such ending, so a build of such a tree is never
 * released.
 */
const changesMark = '-dirty';

const headFields = /^([0-9a-f]{40,64}) ([0-9]+)$/u;

/**
 * The version of the commit checked out, by `versionOf`: two builds of one commit carry one
 * version on any machine and in any time zone, and nothing counts or stores a number.
 */
export function createTreeVersions({
  git,
  processRunner,
}: PuniTreeVersionsRequirements): PuniTreeVersions {
  return {
    versionOfTree(root) {
      const shown = processRunner.run(
        ['git', 'show', '--no-patch', '--format=%H %ct', '--end-of-options', 'HEAD'],
        { cwd: root },
      );
      if (shown.kind === 'unstarted') return { unstarted: shown.reason };
      const fields = headFields.exec(shown.stdout.trim());
      if (shown.exitCode !== 0 || fields === null) {
        const said = shown.stderr.trim() || shown.stdout.trim();
        return { failure: `git could not read the commit checked out at ${root}: ${said}` };
      }
      const [, id = '', seconds = ''] = fields;
      const changed = git.listChangedFiles(root);
      if ('failure' in changed) {
        return { failure: `git could not read the changes at ${root}: ${changed.failure}` };
      }
      const version = versionOf({ id, committedAt: new Date(Number(seconds) * 1000) });
      return { version: changed.files.length === 0 ? version : `${version}${changesMark}` };
    },
  };
}
