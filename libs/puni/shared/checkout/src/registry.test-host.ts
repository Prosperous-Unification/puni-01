import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  fixtureRemotes,
  type PuniScratchDirectoryOwner,
  writeRepositoryFile,
} from '@puni-monorepo/shared-testing';
import { formatRegistry } from './registry';

export interface PuniFixtureRegistryPair {
  readonly state: string;
  readonly records: string;
}

export function makeRegistryPair(
  scratchDirectories: PuniScratchDirectoryOwner,
): PuniFixtureRegistryPair {
  const parent = scratchDirectories.createDirectory('puni-registry-');
  const pair = { state: join(parent, 'demo'), records: join(parent, 'demo-records') };
  writeRepositoryFile(pair.state, 'puni.json', formatRegistry('system-state', fixtureRemotes, 1));
  mkdirSync(pair.records);
  return pair;
}
