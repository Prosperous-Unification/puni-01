import {
  type PuniReviewFinding,
  type PuniWorkflowPoint,
  type PuniWorkflowPointCriterion,
  reviewFindingsOf,
} from '@puni-monorepo/shared-points';
import type { PuniWorkflowSdkCall } from './closing';
import type { PuniRecordsCheckSdk } from './record-task';

/** What a review run keeps of `burokrat review start`; `snapshot` is a working tree's digest, held at `snapshotRef`, and a stress review keeps only criteria and maxRuns. */
export interface PuniReviewTask {
  readonly criteria?: readonly PuniWorkflowPointCriterion[];
  readonly maxRuns?: number;
  readonly root?: string;
  readonly commit?: string;
  readonly snapshot?: string;
  readonly snapshotRef?: string;
}

/** Burokrat services that run a review and file its findings with the scored points. */
export interface PuniFindingsSdk extends PuniRecordsCheckSdk {
  readonly burokrat: PuniRecordsCheckSdk['burokrat'] & {
    readonly review: {
      readonly start: PuniWorkflowSdkCall<
        | { readonly request: string; readonly state: string }
        | { readonly requested: unknown; readonly state: string },
        PuniReviewTask
      >;
      readonly file: PuniWorkflowSdkCall<
        {
          readonly state: string;
          readonly title: string;
          readonly topics: string;
          readonly summary: string;
          readonly completed: {
            readonly runs: readonly number[];
            readonly findings: readonly PuniReviewFinding[];
            readonly points: readonly PuniWorkflowPoint[];
          };
        },
        { readonly path: string; readonly findings: readonly unknown[] }
      >;
    };
  };
}

/** The Findings a review files: {@link reviewFindingsOf} of its points, as a review marked `bug-proofs` is. */
export function findingsOf(points: readonly PuniWorkflowPoint[]): readonly PuniReviewFinding[] {
  return reviewFindingsOf(points, { proving: true });
}
