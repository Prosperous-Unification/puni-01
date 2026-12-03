import type { Commands } from '@puni-monorepo/shared-command';
import type { Services } from '@puni-monorepo/shared-service';
import type { Advanced, AdvanceInput } from './advance';

/** A parsed `intent advance` request: the JSON text of an {@link AdvanceInput}. */
export interface AdvanceRequest {
  readonly kind: 'navigator intent advance';
  readonly input: string;
}

/** The leaves of the intent group, by command path. */
export interface IntentLeaves {
  readonly 'navigator intent advance': {
    readonly request: AdvanceRequest;
    readonly input: AdvanceInput;
    readonly output: Advanced;
  };
}

/** The commands of the intent group, as the command line runs them. */
export type IntentCommands = Commands<IntentLeaves>;

/** What the intent module exports: the services of its leaves, by command path. */
export interface IntentExports {
  readonly navigatorIntentServices: Services<IntentLeaves>;
}
