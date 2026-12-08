import { join } from 'node:path';
import { formatRegistry } from '@puni-monorepo/shared-checkout';
import {
  fixtureRemotes,
  runGit,
  type PuniScratchDirectoryOwner,
  writeProject,
  writeRepositoryFile,
} from '@puni-monorepo/shared-testing';
import { latestRulesVersion } from '@puni-monorepo/burokrat-check';

export function makeStateRepository(scratchDirectories: PuniScratchDirectoryOwner): string {
  const root = join(scratchDirectories.createDirectory('puni-cli-'), 'demo');
  const purposes = new Map([['app', 'changing the app']]);
  writeRepositoryFile(
    root,
    'puni.json',
    formatRegistry('system-state', fixtureRemotes, latestRulesVersion, purposes),
  );
  writeProject(root, 'apps/one', 'one', { readWhen: 'changing one', readFirst: 'src/index.ts' });
  writeRepositoryFile(root, 'libs/.gitkeep', '');
  runGit(root, ['init', '-q']);
  return root;
}
