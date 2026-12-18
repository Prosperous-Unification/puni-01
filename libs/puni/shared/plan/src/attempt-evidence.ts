type Revision = { readonly sha: string } | { readonly unavailable: string };

interface RevisionPair {
  readonly base: Revision;
  readonly candidate: Revision;
}

interface Condition {
  readonly check: string;
  readonly location?: {
    readonly file?: string;
    readonly symbol?: string;
    readonly case?: string;
    readonly assertion?: string;
    readonly line?: number;
  };
  /** Durable reference to the scrubbed producer evidence for this condition. */
  readonly evidenceRef: string;
}

interface Failure extends Condition {
  readonly failureClass: string;
  readonly reason: { readonly specific: string } | { readonly unknown: string };
  readonly diagnostic: string;
}

interface CompletedCheck extends Condition {
  readonly condition: string;
  readonly executedCases: readonly string[];
  readonly passedCases: readonly string[];
  readonly passedAssertions: readonly { readonly case: string; readonly assertion: string }[];
}

interface CheckContext {
  readonly phase: string;
  readonly side: 'with' | 'without' | 'neither';
  readonly intended: RevisionPair;
  readonly observed: RevisionPair;
  readonly gate?: {
    readonly invocation: string;
    readonly project: string;
    readonly target: string;
    readonly selectedTasks: readonly string[];
    readonly effectiveTree: Revision;
  };
}

/** Each receipt describes one check invocation. Its observed pair comes from the
 * producer so a moved base or unavailable revision stays visible to consumers. */
export interface PuniAttemptReceipt extends CheckContext {
  readonly failures: readonly Failure[];
  readonly completed: readonly CompletedCheck[];
}

/** Assemble one logical attempt before its outcome is shortened for display.
 * Keep the worker pair once and attach each invocation's context to its own
 * failures and coverage, including checks completed before a later refusal. */
export function attemptEvidence({
  worker,
  receipts,
}: {
  readonly worker: RevisionPair;
  readonly receipts: readonly PuniAttemptReceipt[];
}) {
  const failures: (Failure & CheckContext)[] = [];
  const completed: (CompletedCheck & CheckContext)[] = [];
  for (const { failures: conditions, completed: checks, ...context } of receipts) {
    for (const condition of conditions) failures.push({ ...context, ...condition });
    for (const check of checks) completed.push({ ...context, ...check });
  }
  return { worker, failures, completed };
}
