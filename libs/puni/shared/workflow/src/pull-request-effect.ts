import type { PuniWbsCompletion } from './wbs-sync';
import { refuseWorkflow } from './failures';
import type { PuniTaskEffect } from './task-effects';

/** A pull request target with a branch dedicated to this operation and an exact Git head. */
export interface PuniPullRequestTarget {
  readonly repository: string;
  readonly baseBranch: string;
  readonly headBranch: string;
  readonly head: string;
}

/** A forge lookup includes closed and merged requests for the same repository and branch pair. */
export interface PuniPullRequestProvider {
  requests(target: PuniPullRequestTarget): Promise<readonly PuniWbsCompletion[]>;
  /** The forge must prevent duplicate open requests for the repository and branch pair. */
  open(target: PuniPullRequestTarget): Promise<void>;
}

export function pullRequestEffect(
  target: PuniPullRequestTarget,
  provider: PuniPullRequestProvider,
): PuniTaskEffect<PuniWbsCompletion> {
  const pinned = { ...target };
  if (!/^[a-f0-9]{40}$/u.test(pinned.head))
    return refuseWorkflow('the pull request target must pin an exact Git commit');
  const decode = (value: unknown): PuniWbsCompletion => {
    if (
      value === null ||
      typeof value !== 'object' ||
      !('pullNumber' in value) ||
      !('head' in value) ||
      value.head !== pinned.head ||
      typeof value.pullNumber !== 'number' ||
      !Number.isSafeInteger(value.pullNumber) ||
      value.pullNumber < 1
    )
      return refuseWorkflow('the pull request evidence does not match the pinned commit');
    return { pullNumber: value.pullNumber, head: value.head };
  };
  const observe = async () => {
    const matching = await provider.requests(pinned);
    if (matching.length === 0) return { kind: 'retry_safe' } as const;
    const request = matching.at(0);
    if (matching.length !== 1 || request?.head !== pinned.head)
      return {
        kind: 'uncertain',
        reason: 'the pull request history does not identify one request at the pinned commit',
      } as const;
    return { kind: 'found', value: decode(request) } as const;
  };
  return {
    name: 'pull-request',
    identity: JSON.stringify([
      pinned.repository,
      pinned.baseBranch,
      pinned.headBranch,
      pinned.head,
    ]),
    decode,
    observe,
    async apply() {
      await provider.open(pinned);
      const observed = await observe();
      if (observed.kind !== 'found')
        return refuseWorkflow('the forge did not confirm one pull request at the pinned commit');
      return observed.value;
    },
  };
}
