import { defineException } from 'application-exception';

export const PuniReviewRefused = defineException({
  tag: 'puni/burokrat-review/ReviewRefused',
  message: ({
    reason,
  }: {
    readonly reason: string;
    readonly repair?: 'record-values' | undefined;
  }) => reason,
});

export const PuniReviewInputFailed = defineException({
  tag: 'puni/burokrat-review/ReviewInputFailed',
  message: ({ reason }: { readonly reason: string }) => reason,
});

export function refuseReview(reason: string, repair?: 'record-values'): never {
  throw new PuniReviewRefused({ details: { reason, repair } });
}

/**
 * Refuses a well-formed filing claim whose record kind this CLI does not file: a CLI from another
 * rules version made it, and only that CLI can finish it, so the claim stays where it is. The
 * commit is the one saved in `cliCommit` beside the run's state, or undefined where none is saved.
 */
export function refuseClaimOfUnfiledKind({
  claim,
  kind,
  rules,
  cliCommit,
}: {
  readonly claim: string;
  readonly kind: string;
  readonly rules: number;
  readonly cliCommit: { readonly path: string; readonly commit: string | undefined };
}): never {
  const made = `${claim} claims a record of kind ${kind} at rules version ${String(rules)}, a kind this CLI does not file`;
  const cli =
    cliCommit.commit === undefined
      ? `the CLI that made it (${cliCommit.path} names no commit)`
      : `the CLI built from commit ${cliCommit.commit}, saved in ${cliCommit.path}`;
  refuseReview(`${made}; finish the filing with ${cli}, and keep the claim in place`);
}
