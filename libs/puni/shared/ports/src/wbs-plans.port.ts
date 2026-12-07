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
}
