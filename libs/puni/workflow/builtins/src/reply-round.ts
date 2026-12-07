import { type PuniRecordLeak, leakIn } from '@puni-monorepo/shared-points';
import type { PuniServiceCallEnv, PuniServiceCall } from '@puni-monorepo/shared-service';
import type { PuniReplyVerdict, PuniReplyStamp } from '@puni-monorepo/shared-workflow';
import type { PuniPlanningLook, PuniPlanningRunRepositories } from '@puni-monorepo/shared-planning';
import type { PuniRunFiling } from '@puni-monorepo/shared-records';

/** When, and by which puni, an SDK call was made. */
interface CallMeta {
  readonly finishedAt: string;
  readonly puniVersion: string;
}

/** One SDK call as a workflow sees it: its bag in, its output out, and its {@link CallMeta}. */
export type PuniWorkflowSdkCallWithMeta<Input, Output> = (call: PuniServiceCall<Input>) => Promise<{
  readonly output: Output;
  readonly meta: CallMeta;
}>;

/** The paths of this host a run's documents may not name. */
export function hostRoots(
  repositories: PuniPlanningRunRepositories,
  env: PuniServiceCallEnv,
): readonly string[] {
  return [env.workspace.root, repositories.state.root, repositories.records.root];
}

/** A refusal of a reply, under `code`. */
export function refuseReply(
  code: string,
  reason: string,
): Extract<PuniReplyVerdict<never>, { kind: 'refused' }> {
  return { kind: 'refused', code, reason };
}

/** The refusal of a reply that holds `leak`. */
export function refuseLeak({ code, problem }: PuniRecordLeak) {
  return refuseReply(code, `the reply cannot be kept: ${problem}`);
}

/**
 * The verdict of a reply after which the run files `filing`, as its `update` says: accepted, unless
 * `checked`, all that is judged of the filing, holds what no record may.
 */
export function judgeFiling<Update extends object>(
  update: Update,
  filing: PuniRunFiling,
  checked: object,
  roots: readonly string[],
) {
  const leak = leakIn(checked, roots);
  return leak === undefined
    ? ({ kind: 'accepted', update: { ...update, filing } } as const)
    : refuseReply(leak.code, `what the run would file cannot be kept: ${leak.problem}`);
}

/** `value` with `withheld` in place of each text that `isWithheld` picks. */
function replaceTexts<Value>(value: Value, isWithheld: (text: string) => boolean): Value;
function replaceTexts(value: unknown, isWithheld: (text: string) => boolean): unknown {
  const read: unknown = JSON.parse(JSON.stringify(value), (_key, held: unknown) =>
    typeof held === 'string' && isWithheld(held) ? 'withheld' : held,
  );
  return read;
}

/**
 * `value`, kept by a run, with each text withheld that names a path of `roots`. What a run kept before
 * it was given a directory of its own was not checked for that one, and no reply can change it now.
 */
export function withholdPaths<Value>(value: Value, roots: readonly string[]): Value {
  return replaceTexts(value, (text) => leakIn({ text }, roots)?.code === 'host-path');
}

/**
 * The stamp of a reply of `node`, which the run reached at `reachedAt`, taken at the time of `meta`.
 * Who made it, where and with which model say what their hosts named them; what no record may hold of
 * that, given the paths of `roots`, is `withheld`.
 */
export function stampOf(
  node: string,
  reachedAt: string | undefined,
  { output: look, meta }: { readonly output: PuniPlanningLook; readonly meta: CallMeta },
  env: PuniServiceCallEnv,
  { made, refusals }: PuniReplyStamp,
  roots: readonly string[],
) {
  const endedAt = meta.finishedAt;
  const stamp = {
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
  return replaceTexts(stamp, (text) => leakIn({ text }, roots) !== undefined);
}
