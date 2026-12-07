import type { PuniCommandBindingTable } from '@puni-monorepo/shared-command';
import type {
  PuniRecordAddCommandSignature,
  PuniRecordAddRequest,
  PuniRecordFiling,
} from '@puni-monorepo/shared-records';
import type { PuniServiceTable } from '@puni-monorepo/shared-service';

/** A parsed `run log` request: the run's title, topics and summary, and its body file. */
export type PuniDashRunLogRequest = PuniRecordAddRequest<'dash run log'>;

/** What the run module needs from its host. */
export interface PuniDashRunRequirements {
  readonly recordFiling: PuniRecordFiling;
}

/** The command signatures of the run group, by command path. */
export interface PuniDashRunCommandSignatures {
  readonly 'dash run log': PuniRecordAddCommandSignature<'dash run log'>;
}

/** The commands of the run group, as the command line runs them. */
export type PuniDashRunCommandBindings = PuniCommandBindingTable<PuniDashRunCommandSignatures>;

/** What the run module exports: the services of its commands, by command path. */
export interface PuniDashRunExports {
  readonly dashRunServices: PuniServiceTable<PuniDashRunCommandSignatures>;
}
