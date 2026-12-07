import type { PuniOrFailure } from '@puni-monorepo/shared-failures';
import type { PuniUnplannedDecision } from '@puni-monorepo/shared-plan';
import type { PuniProcessWorkspace } from '@puni-monorepo/shared-workflow';

export interface PuniLeafBuildOptions {
  readonly root: string;
  readonly remote: string;
  readonly branch: string;
  readonly runId: string;
  readonly key: string;
  readonly mayMerge: boolean;
  readonly openPullRequest: (directory: string, branch: string, title: string) => Promise<string>;
  readonly pullRequestEnd: (
    directory: string,
    branch: string,
  ) => Promise<{ readonly merged: string } | { readonly closed: string } | undefined>;
  readonly pullRequestChecks: (
    directory: string,
    branch: string,
  ) => Promise<PuniOrFailure<{ readonly passed: true }> | undefined>;
  readonly mergePullRequest: (
    directory: string,
    branch: string,
    head: string,
  ) => Promise<{ readonly merged: string } | { readonly refused: string }>;
  readonly agent: (
    leaf: { readonly number: string },
    attempt: number,
    workspace: PuniProcessWorkspace,
    earlier?: string,
  ) => Promise<PuniOrFailure<{ readonly points: readonly PuniUnplannedDecision[] }>>;
  readonly testCommand: (
    file: string,
    title: string | undefined,
    report: string,
  ) => readonly string[];
  readonly gateCommand: readonly string[];
}
