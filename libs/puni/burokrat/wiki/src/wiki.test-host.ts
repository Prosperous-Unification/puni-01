import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { formatRegistry } from '@puni-monorepo/shared-checkout';
import {
  fixtureRemotes,
  runGit,
  type PuniScratchDirectoryOwner,
  writeProject,
  writeRepositoryFile,
} from '@puni-monorepo/shared-testing';

export function formatFixtureRegistry(map: Readonly<Record<string, string>>): string {
  return formatRegistry('system-state', fixtureRemotes, 1, new Map(Object.entries(map)));
}

export function makeRepository(scratchDirectories: PuniScratchDirectoryOwner): string {
  const root = join(scratchDirectories.createDirectory('puni-wiki-'), 'demo');
  writeRepositoryFile(root, 'puni.json', formatFixtureRegistry({ app: 'changing the app' }));
  writeRepositoryFile(root, 'project.json', JSON.stringify({ name: 'workspace' }));
  writeProject(root, 'apps/one', 'one', {
    readWhen: 'changing the one app',
    readFirst: 'src/index.ts',
  });
  mkdirSync(join(root, 'libs'));
  writeRepositoryFile(root, 'wiki/gate.md', '---\ntitle: Gate\nread-when: the gate fails\n---\n');
  runGit(root, ['init', '-q']);
  runGit(root, ['add', '-A']);
  return root;
}
