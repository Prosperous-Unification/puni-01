/**
 * Why an operation did not work: git refused, a round got no reply, a leaf's agent made no commit.
 * Its caller reports it or tries again. A value that is wrong rather than an operation that failed
 * is a `PuniValueOrProblem`'s `problem` instead.
 */
export interface PuniFailure {
  readonly failure: string;
}

/** What an operation answers: its `Payload` when it worked, or the {@link PuniFailure} it ended in. */
export type PuniOrFailure<Payload> = Payload | PuniFailure;
