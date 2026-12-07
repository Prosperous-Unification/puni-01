import type { PuniServiceCallEnv } from '@puni-monorepo/shared-service';
import type { PuniRunLink } from './document-parts';

/**
 * The run `env` runs for, as a record it files names it: its id, workflow, the digest of the
 * workflow's description, the commit it started at and the WBS work item it is about, where it has
 * them, and when it started. An env with no run, or one whose run names no description digest, is
 * an error: puni's engine gives both to every task it runs. Where a record may be filed outside a
 * run, as a review may, the caller asks only when `env.run` is set.
 */
export function runLinkOf(env: PuniServiceCallEnv): PuniRunLink {
  const { run } = env;
  if (run === undefined) throw new Error('the task ran with no run in its env');
  const { runId, workflow, definitionDigest, startCommit, startedAt, subject } = run;
  if (definitionDigest === undefined) {
    throw new Error(`the run ${runId} names no digest of its workflow's description in its env`);
  }
  return {
    id: runId,
    workflow,
    definitionDigest,
    ...(startCommit === undefined ? {} : { startCommit }),
    startedAt,
    ...(subject === undefined ? {} : { subject }),
  };
}
