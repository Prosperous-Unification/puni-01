import type {
  PuniCheckoutFilesResource,
  PuniRepositoryRegistryResource,
} from '@puni-monorepo/shared-checkout';
import type { PuniCommandBindingTable } from '@puni-monorepo/shared-command';
import type {
  PuniRecordAddCommandSignature,
  PuniRecordAddRequest,
  PuniRecordFiling,
  PuniRecordsCatalog,
} from '@puni-monorepo/shared-records';
import type { PuniCommandSignature, PuniServiceTable } from '@puni-monorepo/shared-service';

export type PuniIdeaAddRequest = PuniRecordAddRequest<'navigator idea add'> & {
  /** What the author asked for, in their own words: kept verbatim beside the body's write-up. */
  readonly asked: string;
  /** The day the idea is relevant again, or is checked and maybe dropped: YYYY-MM-DD. */
  readonly due: string;
  /** Each condition under which the idea is a go, in order. */
  readonly conditions: readonly string[];
};

/** A waiting idea whose day has come, or that names none. */
export interface PuniDueIdea {
  readonly path: string;
  readonly title: string;
  readonly topics: readonly string[];
  /** The author's own words; absent where the idea was filed before ideas kept them. */
  readonly asked: string | null;
  /** Absent where the idea holds no data block, as one filed before ideas had one. */
  readonly due: string | null;
  readonly conditions: readonly { readonly id: string; readonly text: string }[];
}

export interface PuniIdeaRequirements {
  readonly recordFiling: PuniRecordFiling;
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
  readonly checkoutFiles: PuniCheckoutFilesResource;
  readonly recordsCatalog: PuniRecordsCatalog;
  /** Today in UTC as YYYY-MM-DD. */
  readonly ideaToday: () => string;
}

export interface PuniIdeaCommandSignatures {
  readonly 'navigator idea add': PuniCommandSignature & {
    readonly request: PuniIdeaAddRequest;
    readonly input: PuniRecordAddCommandSignature<'navigator idea add'>['input'] & {
      readonly asked: string;
      readonly due: string;
      readonly conditions: readonly string[];
    };
    readonly output: PuniRecordAddCommandSignature<'navigator idea add'>['output'];
  };
  readonly 'navigator idea due': PuniCommandSignature & {
    readonly request: {
      readonly kind: 'navigator idea due';
      /** The day to judge by, YYYY-MM-DD; today in UTC when left out. */
      readonly on?: string | undefined;
      readonly json: boolean;
    };
    readonly input: { readonly on?: string | undefined };
    readonly output: readonly PuniDueIdea[];
  };
}

export type PuniIdeaCommandBindings = PuniCommandBindingTable<PuniIdeaCommandSignatures>;

export interface PuniIdeaExports {
  readonly navigatorIdeaServices: PuniServiceTable<PuniIdeaCommandSignatures>;
}
