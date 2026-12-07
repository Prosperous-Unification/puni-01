import { join } from 'node:path';
import type {
  PuniCheckoutFilesResource,
  PuniRepositoryRegistryResource,
} from '@puni-monorepo/shared-checkout';
import { PuniAnsibleMissing } from './failures';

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
