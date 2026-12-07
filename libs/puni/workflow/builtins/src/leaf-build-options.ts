import type { PuniOrFailure } from '@puni-monorepo/shared-failures';
import type { PuniUnplannedDecision } from '@puni-monorepo/shared-plan';
import type { PuniProcessWorkspace } from '@puni-monorepo/shared-workflow';

/**
 * What the git side of a build is made from, as the host's `createGitLeafBuilds` takes it, but its
 * sandboxes: with how to open a pull request and ask the forge whether one merged.
 */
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
  /**
   * Has a fresh agent do `attempt` at `leaf` in `workspace`, told `earlier`, why the attempt
   * before failed, when one did; answers the decisions it made that the plan did not.
   */
  readonly agent: (
    leaf: { readonly number: string },
    attempt: number,
    workspace: PuniProcessWorkspace,
    earlier?: string,
  ) => Promise<PuniOrFailure<{ readonly points: readonly PuniUnplannedDecision[] }>>;
  /** The command that runs a leaf's test, and writes its JUnit report to the path `report`. */
  readonly testCommand: (
    file: string,
    title: string | undefined,
    report: string,
  ) => readonly string[];
  readonly gateCommand: readonly string[];
}
