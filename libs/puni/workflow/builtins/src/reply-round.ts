import type { Leak } from '@puni-monorepo/shared-points';
import type { Env, ServiceCall } from '@puni-monorepo/shared-service';
import type { ReplyVerdict, RoundStamp } from '@puni-monorepo/shared-workflow';
import type { RunLook, RunRepositories } from './closing';

/** When, and by which puni, an SDK call was made. */
interface CallMeta {
  readonly finishedAt: string;
  readonly puniVersion: string;
}

/** One SDK call as a workflow sees it: its bag in, its output out, and its {@link CallMeta}. */
export type StampedCall<Input, Output> = (call: ServiceCall<Input>) => Promise<{
  readonly output: Output;
  readonly meta: CallMeta;
}>;

/** The paths of this host a run's documents may not name. */
export function hostRoots(repositories: RunRepositories, env: Env): readonly string[] {
  return [env.workspace.root, repositories.state.root, repositories.records.root];
}

/** A refusal of a reply, under `code`. */
export function refused(
  code: string,
  reason: string,
): Extract<ReplyVerdict<never>, { kind: 'refused' }> {
  return { kind: 'refused', code, reason };
}

/** The refusal of a reply that holds `leak`. */
export function refuseLeak({ code, problem }: Leak) {
  return refused(code, `the reply cannot be kept: ${problem}`);
}

/** The stamp of a reply of `node`, which the run reached at `reachedAt`, taken at the time of `meta`. */
export function stampOf(
  node: string,
  reachedAt: string | undefined,
  { output: look, meta }: { readonly output: RunLook; readonly meta: CallMeta },
  env: Env,
  { made, refusals }: RoundStamp,
) {
  const endedAt = meta.finishedAt;
  return {
    node,
    startedAt: reachedAt ?? endedAt,
    endedAt,
    actor: env.actor,
    host: env.host.id,
    puni: meta.puniVersion,
    head: look.head,
    tree: look.tree,
    made,
    refusals,
  };
}
