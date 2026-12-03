import type { Commands } from '@puni-monorepo/shared-command';
import type { Intent, IntentStart } from '@puni-monorepo/shared-intent';
import type { RecordRef } from '@puni-monorepo/shared-records';
import type { Service, Services } from '@puni-monorepo/shared-service';
import type { Advanced, AdvanceInput } from './advance';
import type { IntentNext } from './next';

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

/** What an intent is started from: an inspection that allows one, as its record holds it. */
export interface IntentStartInput extends Pick<IntentStart, 'revision' | 'run' | 'settings'> {
  readonly inspection: { readonly ref: RecordRef; readonly document: unknown };
  /** The id of the group of plans it replaces. */
  readonly group?: string | undefined;
}

/** A new intent, and what its first node is shown. */
export interface IntentStarted {
  readonly intent: Intent;
  readonly next: IntentNext;
}

/** What the service that starts an intent takes and answers. Only workflows call it; it is no command. */
export interface IntentOperations {
  readonly 'navigator intent start': {
    readonly input: IntentStartInput;
    readonly output: IntentStarted;
  };
}

/** The services of {@link IntentOperations}, by path. */
export type IntentRunServices = {
  readonly [Path in keyof IntentOperations]: Service<
    IntentOperations[Path]['input'],
    IntentOperations[Path]['output']
  >;
};

/** What the intent module exports: the services of its leaves and of runs, by path. */
export interface IntentExports {
  readonly navigatorIntentRunServices: IntentRunServices;
  readonly navigatorIntentServices: Services<IntentLeaves>;
}
