import type { PuniRecordsRepository } from '@puni-monorepo/shared-records';
import type { PuniResolvedPlanningSettings } from './contract';
import type { PuniAcceptanceSettings } from './settings-definition';

export interface PuniRunRepository {
  readonly root: string;
  readonly remote: string;
  readonly url: string;
  readonly branch: string;
}

export interface PuniPlanningRunRepositories {
  readonly state: PuniRunRepository;
  readonly records: PuniRecordsRepository & { readonly url: string };
}

export interface PuniPlanningPinInput {
  readonly settings?: string | undefined;
  readonly set?: string | undefined;
}

export interface PuniPlanningPin<Settings extends PuniAcceptanceSettings> {
  readonly commit: string;
  readonly tree: string;
  readonly repositories: PuniPlanningRunRepositories;
  readonly settings: PuniResolvedPlanningSettings<Settings>;
}

/** Only files and records can be looked up. */
export interface PuniCitedSource {
  readonly kind: 'file' | 'record' | 'command' | 'url';
  readonly at: string;
}

export interface PuniPlanningLookInput {
  readonly repositories: PuniPlanningRunRepositories;
  readonly commit: string;
  readonly branches?: boolean | undefined;
  readonly sources?: readonly PuniCitedSource[] | undefined;
}

export interface PuniPlanningLook {
  readonly head: string;
  readonly tree: string;
  readonly missing: readonly string[];
}
