import type { PuniCommandBindingTable } from '@puni-monorepo/shared-command';
import type {
  PuniRecordAddCommandSignature,
  PuniRecordAddRequest,
  PuniRecordFiling,
} from '@puni-monorepo/shared-records';
import type { PuniServiceTable } from '@puni-monorepo/shared-service';

export type PuniResearchAddRequest = PuniRecordAddRequest<'navigator research add'>;

export interface PuniResearchRequirements {
  readonly recordFiling: PuniRecordFiling;
}

export interface PuniResearchCommandSignatures {
  readonly 'navigator research add': PuniRecordAddCommandSignature<'navigator research add'>;
}

export type PuniResearchCommandBindings = PuniCommandBindingTable<PuniResearchCommandSignatures>;

export interface PuniResearchExports {
  readonly navigatorResearchServices: PuniServiceTable<PuniResearchCommandSignatures>;
}
