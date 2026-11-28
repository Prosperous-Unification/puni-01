import type { RepositoryRegistryResource } from '@puni-monorepo/shared-checkout';
import type { ReviewTemplateReference, ReviewTemplates } from '@puni-monorepo/shared-records';
import { type Service, serviceOf } from '@puni-monorepo/shared-service';
import type { TemplatesInput } from './contract';

/**
 * The service `burokrat assess templates` runs: the template versions of the system-state
 * repository found from the call's workspace root. An unreadable repository or catalog is
 * thrown as `ReviewTemplateFailed` or a checkout defect.
 */
export function createTemplatesService({
  checkoutRegistry,
  reviewTemplates,
}: {
  readonly checkoutRegistry: RepositoryRegistryResource;
  readonly reviewTemplates: ReviewTemplates;
}): Service<TemplatesInput, readonly ReviewTemplateReference[]> {
  return serviceOf('burokrat assess templates', (root) =>
    reviewTemplates.list(
      checkoutRegistry.resolve(checkoutRegistry.locate(root), 'system-state').root,
    ),
  );
}
