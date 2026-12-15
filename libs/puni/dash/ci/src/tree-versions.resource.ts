import type { PuniGit, PuniProcessRunner } from '@puni-monorepo/shared-ports';
import { versionOf } from '@puni-monorepo/shared-releases';
import type { PuniTreeVersions } from './contract';

export interface PuniTreeVersionsRequirements {
  readonly git: PuniGit;
  readonly processRunner: PuniProcessRunner;
}

/** Ends a version whose tree, untracked too (builds take them), differs from HEAD: unreleasable. */
const changesMark = '-dirty';

const headFields = /^([0-9a-f]{40,64}) ([0-9]+)$/u;

/** The checked-out commit's version by `versionOf`: same on any machine and zone; no counter. */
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
