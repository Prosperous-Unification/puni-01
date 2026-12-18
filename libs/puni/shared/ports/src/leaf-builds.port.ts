export interface PuniUnplannedDecision {
  readonly question: string;
  readonly decision: string;
  readonly againstDesign: boolean;
  readonly touches: readonly string[];
}

export interface PuniLeafCandidate {
  readonly base: string;
  readonly commit: string;
  readonly commits: readonly string[];
  readonly paths: readonly string[];
  readonly pushes: readonly string[];
  readonly docsNone: readonly string[];
  readonly points: readonly PuniUnplannedDecision[];
}

/** Only `failed` shows the behaviour was missing; `broken` never ran. */
export type PuniTestRun =
  | { readonly kind: 'passed' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'broken'; readonly why: string };

/** A logical attempt retains this identity across executor and lease changes. */
export interface PuniLeafOrigin {
  readonly runId: string;
  readonly leaf: string;
  readonly attempt: number;
}

/** The private receipt identifies a particular checkout even after its directory is reused. */
export interface PuniBoundWorktree {
  readonly directory: string;
  readonly base: string;
  readonly receipt: string;
}

/** Old started entries can predate attempt numbering, origin tracking and receipt binding. */
export interface PuniLeafAttempt {
  readonly attempt?: number;
  readonly origin?: PuniLeafOrigin;
  readonly worktree?: PuniBoundWorktree;
}

export type PuniBindWorktree = (
  number: string,
  attempt: number,
  worktree: PuniBoundWorktree,
) => Promise<void>;

/** Each new effect is dispatched under the current executor's lease. */
export interface PuniLeafExecution {
  readonly runId: string;
  readonly holder: string;
  readonly signal?: AbortSignal | undefined;
  dispatch(apply?: () => void): Promise<void>;
}

/** SQLite-backed operations for claiming a journal across independent build stores. */
export interface PuniBuildJournalStores {
  withJournalClaim<Value>(directory: string, apply: (journal: string) => Value): Value;
  canonicalPath(path: string): string;
  storeFile(path: string): string;
  legacyBuildStores(records: string): readonly string[];
  snapshotAt(path: string): {
    readonly runId: string;
    readonly record: unknown;
    readonly checkpoint: unknown;
  };
}
