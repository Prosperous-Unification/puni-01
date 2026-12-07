import { type PuniRecordLeak, leakIn } from '@puni-monorepo/shared-points';
import type { PuniServiceCallEnv, PuniServiceCall } from '@puni-monorepo/shared-service';
import type { PuniReplyVerdict, PuniReplyStamp } from '@puni-monorepo/shared-workflow';
import type { PuniPlanningLook, PuniPlanningRunRepositories } from '@puni-monorepo/shared-planning';
import type { PuniRunFiling } from '@puni-monorepo/shared-records';

interface CallMeta {
  readonly finishedAt: string;
  readonly puniVersion: string;
}

export type PuniWorkflowSdkCallWithMeta<Input, Output> = (call: PuniServiceCall<Input>) => Promise<{
  readonly output: Output;
  readonly meta: CallMeta;
}>;

export function hostRoots(
  repositories: PuniPlanningRunRepositories,
  env: PuniServiceCallEnv,
): readonly string[] {
  return [env.workspace.root, repositories.state.root, repositories.records.root];
}

export function refusedReply(
  code: string,
  reason: string,
): Extract<PuniReplyVerdict<never>, { kind: 'refused' }> {
  return { kind: 'refused', code, reason };
}

export function refusedLeak({ code, problem }: PuniRecordLeak) {
  return refusedReply(code, `the reply cannot be kept: ${problem}`);
}

export function judgeFiling<Update extends object>(
  update: Update,
  filing: PuniRunFiling,
  checked: object,
  roots: readonly string[],
) {
  const leak = leakIn(checked, roots);
  return leak === undefined
    ? ({ kind: 'accepted', update: { ...update, filing } } as const)
    : refusedReply(leak.code, `what the run would file cannot be kept: ${leak.problem}`);
}

function replaceTexts<Value>(value: Value, isWithheld: (text: string) => boolean): Value;
function replaceTexts(value: unknown, isWithheld: (text: string) => boolean): unknown {
  const read: unknown = JSON.parse(JSON.stringify(value), (_key, held: unknown) =>
    typeof held === 'string' && isWithheld(held) ? 'withheld' : held,
  );
  return read;
}

/** What a run kept before it was given a directory of its own was not checked for that one, and no reply can change it now. */
export function withholdPaths<Value>(value: Value, roots: readonly string[]): Value {
  return replaceTexts(value, (text) => leakIn({ text }, roots)?.code === 'host-path');
}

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
