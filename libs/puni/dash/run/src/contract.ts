import type { PuniCommandBindingTable } from '@puni-monorepo/shared-command';
import type {
  PuniRecordAddCommandSignature,
  PuniRecordAddRequest,
  PuniRecordFiling,
} from '@puni-monorepo/shared-records';
import type { PuniServiceTable } from '@puni-monorepo/shared-service';

export type PuniDashRunLogRequest = PuniRecordAddRequest<'dash run log'>;

export interface PuniDashRunRequirements {
  readonly recordFiling: PuniRecordFiling;
}

export interface PuniDashRunCommandSignatures {
  readonly 'dash run log': PuniRecordAddCommandSignature<'dash run log'>;
}

export type PuniDashRunCommandBindings = PuniCommandBindingTable<PuniDashRunCommandSignatures>;

export interface PuniDashRunExports {
  readonly dashRunServices: PuniServiceTable<PuniDashRunCommandSignatures>;
}
