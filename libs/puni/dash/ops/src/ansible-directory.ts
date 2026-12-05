import { join } from 'node:path';
import type {
  CheckoutFilesResource,
  RepositoryRegistryResource,
} from '@puni-monorepo/shared-checkout';
import { AnsibleMissing } from './failures';

/**
 * The absolute `infra/ansible` directory of the repository holding the nearest `puni.json` at or
 * above `root`: the puni repository, whose playbooks converge runs.
 *
 * @throws AnsibleMissing naming where it looked when that repository has none.
 */
export function ansibleDirectoryOf(
  checkoutRegistry: RepositoryRegistryResource,
  checkoutFiles: CheckoutFilesResource,
  root: string,
): string {
  const repository = checkoutRegistry.locate(root);
  const path = join(repository.root, 'infra', 'ansible');
  if (
    checkoutFiles.open(repository.root, repository.type).describe('infra/ansible') !== 'directory'
  ) {
    throw new AnsibleMissing({ details: { path } });
  }
  return path;
}
