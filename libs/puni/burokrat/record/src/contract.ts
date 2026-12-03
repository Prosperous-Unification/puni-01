import type {
  CheckoutFilesResource,
  RepositoryRegistryResource,
} from '@puni-monorepo/shared-checkout';
import type { Commands } from '@puni-monorepo/shared-command';
import type { RecordKind, RecordRef, RecordsCatalog } from '@puni-monorepo/shared-records';
import type { Services } from '@puni-monorepo/shared-service';

/** A parsed `record list` request; `json` is how the command line prints. */
export interface RecordListRequest {
  readonly kind: 'burokrat record list';
  readonly recordKind: RecordKind;
  readonly current: boolean;
  readonly json: boolean;
}

/** A `record list` call's input. */
export interface RecordListInput {
  readonly kind: RecordKind;
  /**
   * Whether to leave out records another one supersedes, refusing a link only one of the two names,
   * and records whose data block says its
   * outcome is rejected, abandoned or conflict. Without it every record is listed.
   */
  readonly current?: boolean | undefined;
}

/** One listed record; its repository-relative path is in `ref`. */
export interface ListedRecord {
  readonly title: string;
  /** The day it was written, `YYYY-MM-DD`. */
  readonly date: string;
  readonly ref: RecordRef;
}

/** What the record module needs from its host. */
export interface RecordRequirements {
  readonly checkoutRegistry: RepositoryRegistryResource;
  readonly checkoutFiles: CheckoutFilesResource;
  readonly recordsCatalog: RecordsCatalog;
}

/** The leaves of the record group, by command path. */
export interface RecordLeaves {
  readonly 'burokrat record list': {
    readonly request: RecordListRequest;
    readonly input: RecordListInput;
    readonly output: readonly ListedRecord[];
  };
}

/** The commands of the record group, as the command line runs them. */
export type RecordCommands = Commands<RecordLeaves>;

/** What the record module exports: the services of its leaves, by command path. */
export interface RecordExports {
  readonly burokratRecordServices: Services<RecordLeaves>;
}
