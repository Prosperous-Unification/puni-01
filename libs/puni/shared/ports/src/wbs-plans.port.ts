export interface PuniWbsServer {
  readonly mcpUrl: string;
  /** `wbs_mk_<credential id>.<secret>`, of an agent person of the organization. */
  readonly apiKey: string;
}

export interface PuniWbsStep {
  readonly id: string;
  readonly code: string | null;
}

interface WbsStepNode {
  readonly workItemId: string;
  readonly stepId: string;
}

interface PuniWbsRunTarget {
  readonly node?: WbsStepNode;
  readonly workPackageId: string;
  readonly personId: string;
  readonly workflow: string;
  readonly definitionDigest: string;
  readonly journalPath: string;
  readonly budget?: Readonly<{ toolCalls?: number; contextTokens?: number }>;
}

export interface PuniWbsRunReference {
  readonly journalPath: string;
  readonly runId: string;
}

export interface PuniWbsEventPage {
  readonly cursor: number;
  readonly resynced: boolean;
  readonly leaseExpiresAt?: number;
  readonly liveClaim?: boolean;
  readonly transitions: readonly (
    'claimed' | 'started' | 'completed' | 'blocked' | 'released' | 'claim_expired'
  )[];
}

interface PuniWbsRunCompletion extends PuniWbsRunReference {
  readonly pullNumber: number;
  readonly head: string;
}

/** `at` is epoch milliseconds. */
export type PuniWbsCommand =
  | (WbsStepNode & {
      readonly kind: 'startAttempt';
      readonly at: number;
      readonly reference: string;
    })
  | (WbsStepNode & {
      readonly kind: 'endAttempt';
      readonly outcome: 'succeeded' | 'failed' | 'cancelled';
      readonly at: number;
      readonly note?: string | undefined;
    })
  | (WbsStepNode & { readonly kind: 'setStepBlocked'; readonly isBlocked: boolean })
  | (WbsStepNode & { readonly kind: 'setProgress'; readonly state: 'done' });

export interface PuniWbsPlans {
  readSteps(server: PuniWbsServer, workPackageId: string): Promise<readonly PuniWbsStep[]>;
  /** Applied whole or not at all; a refused batch throws naming the platform's reason. */
  applyCommands(
    server: PuniWbsServer,
    workPackageId: string,
    commands: readonly PuniWbsCommand[],
  ): Promise<void>;
  /** Claims a pinned Step before the local workflow starts. */
  startStep?(
    server: PuniWbsServer,
    target: PuniWbsRunTarget,
  ): Promise<(WbsStepNode & { runId: string }) | null>;
  /** Reads and checkpoints the next page of WBS transitions for this run. */
  readStepEvents?(
    server: PuniWbsServer,
    run: PuniWbsRunReference & { renew?: true },
  ): Promise<PuniWbsEventPage>;
  /** Blocks a Step and releases the workflow's pinned claim. */
  blockStep?(server: PuniWbsServer, run: PuniWbsRunReference): Promise<void>;
  /** Delivers the result of the exact locally completed workflow run. */
  completeStep?(server: PuniWbsServer, completion: PuniWbsRunCompletion): Promise<void>;
}
