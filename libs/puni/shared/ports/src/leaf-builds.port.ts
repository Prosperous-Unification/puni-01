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
