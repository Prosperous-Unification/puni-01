/** An operation that failed; a value that is wrong is a `PuniValueOrProblem`'s `problem` instead. */
export interface PuniFailure {
  readonly failure: string;
}

export type PuniOrFailure<Payload> = Payload | PuniFailure;
