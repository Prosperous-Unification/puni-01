/**
 * A WBS server as a machine reaches it: its MCP endpoint, such as `https://wbs.example/mcp`, and
 * the API key of an agent person of its organization, `wbs_mk_<credential id>.<secret>`.
 */
export interface PuniWbsServer {
  readonly mcpUrl: string;
  readonly apiKey: string;
}

/** One step of a work package's catalogue: its stable id, and its code, `null` when it has none. */
export interface PuniWbsStep {
  readonly id: string;
  readonly code: string | null;
}

/** The step node a plan command acts on: a work item, and a step by its stable id. */
interface WbsStepNode {
  readonly workItemId: string;
  readonly stepId: string;
}

/**
 * One plan command of the platform's `POST /api/work-packages/:id/commands`, of the kinds puni
 * sends: start an attempt at a step node, end the running one with an outcome, say whether the
 * node is blocked, or mark it done. `at` is epoch milliseconds; `reference` labels the attempt.
 */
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

/**
 * The plans of a WBS server, reached as a machine through its MCP endpoint: what a work package's
 * steps are, and applying commands to it.
 */
export interface PuniWbsPlans {
  /** The steps of the work package `workPackageId`, as its work-item read lists them. */
  readSteps(server: PuniWbsServer, workPackageId: string): Promise<readonly PuniWbsStep[]>;
  /**
   * Applies `commands` to the work package `workPackageId` as one batch, which the platform
   * applies whole or not at all. A refused batch throws, naming the platform's reason.
   */
  applyCommands(
    server: PuniWbsServer,
    workPackageId: string,
    commands: readonly PuniWbsCommand[],
  ): Promise<void>;
}
