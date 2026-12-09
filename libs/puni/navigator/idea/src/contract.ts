import type { PuniCommandBindingTable } from '@puni-monorepo/shared-command';
import type {
  PuniRecordAddCommandSignature,
  PuniRecordAddRequest,
  PuniRecordFiling,
} from '@puni-monorepo/shared-records';
import type { PuniServiceTable } from '@puni-monorepo/shared-service';

export type PuniIdeaAddRequest = PuniRecordAddRequest<'navigator idea add'>;

export interface PuniIdeaRequirements {
  readonly recordFiling: PuniRecordFiling;
}

export interface PuniIdeaCommandSignatures {
  readonly 'navigator idea add': PuniRecordAddCommandSignature<'navigator idea add'>;
}

export type PuniIdeaCommandBindings = PuniCommandBindingTable<PuniIdeaCommandSignatures>;

export interface PuniIdeaExports {
  readonly navigatorIdeaServices: PuniServiceTable<PuniIdeaCommandSignatures>;
}
