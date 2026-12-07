export interface PuniDraftProblem<Code extends string = string> {
  readonly code: Code;
  readonly reason: string;
}
