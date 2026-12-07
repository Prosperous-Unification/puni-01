import { join } from 'node:path';
import type {
  PuniCheckoutFilesResource,
  PuniRepositoryRegistryResource,
} from '@puni-monorepo/shared-checkout';
import { PuniAnsibleMissing } from './failures';

/**
 * The absolute `infra/ansible` directory of the repository holding the nearest `puni.json` at or
 * above `root`: the puni repository, whose playbooks converge runs.
 *
 * @throws PuniAnsibleMissing naming where it looked when that repository has none.
 */
export function ansibleDirectoryOf(
  checkoutRegistry: PuniRepositoryRegistryResource,
  checkoutFiles: PuniCheckoutFilesResource,
  root: string,
): string {
  const repository = checkoutRegistry.locate(root);
  const path = join(repository.root, 'infra', 'ansible');
  if (
    checkoutFiles.open(repository.root, repository.type).describe('infra/ansible') !== 'directory'
  ) {
    throw new PuniAnsibleMissing({ details: { path } });
  }
  return path;
}
