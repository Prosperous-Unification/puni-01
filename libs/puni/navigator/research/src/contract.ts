import type { PuniCommandBindingTable } from '@puni-monorepo/shared-command';
import type {
  PuniRecordAddCommandSignature,
  PuniRecordAddRequest,
  PuniRecordFiling,
} from '@puni-monorepo/shared-records';
import type { PuniServiceTable } from '@puni-monorepo/shared-service';

/** A parsed `research add` request: the record's title, topics and summary, and its body file. */
export type PuniResearchAddRequest = PuniRecordAddRequest<'navigator research add'>;

/** What the research module needs from its host. */
export interface PuniResearchRequirements {
  readonly recordFiling: PuniRecordFiling;
}

/** The command signatures of the research group, by command path. */
export interface PuniResearchCommandSignatures {
  readonly 'navigator research add': PuniRecordAddCommandSignature<'navigator research add'>;
}

/** The commands of the research group, as the command line runs them. */
export type PuniResearchCommandBindings = PuniCommandBindingTable<PuniResearchCommandSignatures>;

/** What the research module exports: the services of its commands, by command path. */
export interface PuniResearchExports {
  readonly navigatorResearchServices: PuniServiceTable<PuniResearchCommandSignatures>;
}
