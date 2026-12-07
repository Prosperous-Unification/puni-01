import { describeCause } from '@puni-monorepo/shared-failures';
import type {
  PuniTaskAttempt,
  PuniTaskWbsStep,
  PuniWbsCommand,
  PuniWbsSyncMark,
  PuniWbsSyncReport,
  PuniWbsTarget,
  PuniRunSubject,
} from './contract';
import { ownProperty } from './definition';
import { refuseWorkflow, PuniWbsSyncFailed } from './failures';

/** An attempt outcome as the platform's attempt outcome reads it. */
const platformOutcomes = {
  succeeded: 'succeeded',
  continued: 'succeeded',
  failed: 'failed',
  blocked: 'cancelled',
  timed_out: 'failed',
  cancelled: 'cancelled',
} as const;

/** `instant`, an ISO 8601 string the run recorded, as epoch milliseconds. */
function epochOf(instant: string): number {
  return Date.parse(instant);
}

/** The commands one attempt of task `task` adds after `mark`, and the mark after them. */
function planAttempt(
  node: { readonly workItemId: string; readonly stepId: string },
  label: string,
  attempt: PuniTaskAttempt,
  mark: PuniWbsSyncMark,
): { readonly commands: PuniWbsCommand[]; readonly mark: PuniWbsSyncMark } {
  const commands: PuniWbsCommand[] = [];
  let next = mark;
  if (attempt.number > next.started) {
    if (next.blocked) commands.push({ kind: 'setStepBlocked', ...node, isBlocked: false });
    commands.push({
      kind: 'startAttempt',
      ...node,
      at: epochOf(attempt.startedAt),
      reference: `${label} attempt ${String(attempt.number)}`,
    });
    next = { ...next, started: attempt.number, blocked: false };
  }
  if (
    attempt.outcome !== undefined &&
    attempt.endedAt !== undefined &&
    attempt.number > next.ended
  ) {
    commands.push({
      kind: 'endAttempt',
      ...node,
      outcome: platformOutcomes[attempt.outcome],
      at: epochOf(attempt.endedAt),
      ...(attempt.reason === undefined ? {} : { note: attempt.reason }),
    });
    next = { ...next, ended: attempt.number };
    if (attempt.outcome === 'blocked') {
      commands.push({ kind: 'setStepBlocked', ...node, isBlocked: true });
      next = { ...next, blocked: true };
    }
  }
  return { commands, mark: next };
}

/**
 * The plan commands that bring the step nodes of the run `state` holds up to date in the WBS,
 * and what the run will then have posted, by task. Only tasks that do a step take part, each on
 * the node of its subject's work item and the step id `stepIdOf` gives its code. For each attempt
 * not yet posted: its start, clearing a blockage posted before it; its end, if it ended, its
 * outcome read as the platform's (`continued` as `succeeded`, `blocked` as `cancelled`,
 * `timed_out` as `failed`), with
 * the node then stated blocked; and, once the task is done, the node marked done.
 */
export function planWbsSync(
  state: Omit<PuniSyncSource, 'subject'>,
  workItemId: string,
  steps: Readonly<Record<string, PuniTaskWbsStep>>,
  stepIdOf: (code: string) => string,
): {
  readonly commands: readonly PuniWbsCommand[];
  readonly marks: Record<string, PuniWbsSyncMark>;
} {
  const commands: PuniWbsCommand[] = [];
  const marks: [string, PuniWbsSyncMark][] = [];
  for (const [task, step] of Object.entries(steps)) {
    const node = { workItemId, stepId: stepIdOf(step.code) };
    const label = `puni run ${state.runId} task ${task}`;
    let mark: PuniWbsSyncMark = (state.wbsSync === undefined
      ? undefined
      : ownProperty(state.wbsSync, task)) ?? {
      started: 0,
      ended: 0,
      blocked: false,
      done: false,
    };
    for (const attempt of ownProperty(state.attempts, task) ?? []) {
      const planned = planAttempt(node, label, attempt, mark);
      commands.push(...planned.commands);
      mark = planned.mark;
    }
    if (state.finishedTasks.includes(task) && !mark.done) {
      if (mark.blocked) commands.push({ kind: 'setStepBlocked', ...node, isBlocked: false });
      commands.push({ kind: 'setProgress', ...node, state: 'done' });
      mark = { ...mark, blocked: false, done: true };
    }
    marks.push([task, mark]);
  }
  return { commands, marks: Object.fromEntries(marks) };
}

/** What `work` answers, a failure of the WBS thrown as {@link PuniWbsSyncFailed} naming `what`. */
async function fromWbs<Value>(what: string, work: () => Promise<Value>): Promise<Value> {
  try {
    return await work();
  } catch (cause) {
    throw new PuniWbsSyncFailed({ details: { reason: `${what}: ${describeCause(cause)}` }, cause });
  }
}

/** What a sync reads of a run: its id and subject, its attempts and finished tasks, and its marks. */
export interface PuniSyncSource {
  readonly runId: string;
  readonly subject?: PuniRunSubject | undefined;
  readonly attempts: Readonly<Record<string, readonly PuniTaskAttempt[]>>;
  readonly finishedTasks: readonly string[];
  readonly wbsSync?: Readonly<Record<string, PuniWbsSyncMark>> | undefined;
}

/**
 * Posts to `target` what the run `source` describes has done since its last sync, its step tasks
 * `steps` by task id, as {@link planWbsSync} plans it, and answers what it posted with the marks
 * to record, `undefined` when nothing was posted. A run without a subject, or a step code its
 * work package lacks, is refused naming the run at `path`; a WBS failure is {@link PuniWbsSyncFailed}.
 */
export async function syncRun(
  steps: Readonly<Record<string, PuniTaskWbsStep>>,
  source: PuniSyncSource,
  path: string,
  target: PuniWbsTarget,
): Promise<{
  readonly marks: Readonly<Record<string, PuniWbsSyncMark>> | undefined;
  readonly report: PuniWbsSyncReport;
}> {
  const { subject } = source;
  if (subject === undefined) {
    return refuseWorkflow(`the run ${path} has no subject, so no WBS work item to sync to`);
  }
  const known = await fromWbs('cannot read the steps of the work package', () =>
    target.readSteps(subject.workPackageId),
  );
  const ids = new Map(
    known.flatMap((step) => (step.code === null ? [] : [[step.code, step.id] as const])),
  );
  const missing = Object.values(steps).filter((step) => !ids.has(step.code));
  if (missing.length > 0) {
    refuseWorkflow(
      `the work package ${subject.workPackageId} has no step ${missing.map((step) => step.code).join(', ')}`,
    );
  }
  const plan = planWbsSync(source, subject.workItemId, steps, (code) => ids.get(code) ?? code);
  const report = {
    runId: source.runId,
    workPackageId: subject.workPackageId,
    workItemId: subject.workItemId,
    commands: plan.commands,
  };
  if (plan.commands.length === 0) return { marks: undefined, report };
  await fromWbs('the WBS refused the sync', () =>
    target.applyCommands(subject.workPackageId, plan.commands),
  );
  return { marks: { ...source.wbsSync, ...plan.marks }, report };
}
