import type { PuniServiceCallEnv } from '@puni-monorepo/shared-service';
import type { PuniRunLink } from './document-parts';
import { PuniRunLinkMissing } from './failures';

/** An env with no run, or whose run names no description digest, is an error: the engine gives both to every task. */
export function runLinkOf(env: PuniServiceCallEnv): PuniRunLink {
  const { run } = env;
  if (run === undefined)
    throw new PuniRunLinkMissing({ details: { reason: 'the task ran with no run in its env' } });
  const { runId, workflow, definitionDigest, startCommit, startedAt, subject } = run;
  if (definitionDigest === undefined) {
    throw new PuniRunLinkMissing({
      details: {
        reason: `the run ${runId} names no digest of its workflow's description in its env`,
      },
    });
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
