/** One thing a reply must change: a fixed word for a judge to keep, and the reason in words. */
export interface PuniDraftProblem<Code extends string = string> {
  readonly code: Code;
  readonly reason: string;
}
