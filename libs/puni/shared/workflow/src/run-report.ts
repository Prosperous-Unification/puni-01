import type { PuniWbsCompletion } from './wbs-sync';
import type {
  PuniGraphRunRecord,
  PuniTaskStatus,
  PuniWorkflowDescription,
  PuniWorkflowRunReport,
} from './contract';
import { attemptsAt } from './graph-step';

/** Report retained task state and expose valid WBS evidence once the graph completes. */
export function workflowRunReport(
  record: PuniGraphRunRecord,
  description: PuniWorkflowDescription,
  next: readonly string[],
  createdAt: string | undefined,
  values: unknown,
): PuniWorkflowRunReport {
  const statusOf = (task: string): PuniTaskStatus => {
    const last = attemptsAt(record.attempts, task).at(-1);
    const outcome = last?.outcome === 'timed_out' ? 'failed' : last?.outcome;
    if (record.ended !== undefined) return outcome === 'succeeded' ? 'done' : 'cancelled';
    if (last !== undefined && outcome === undefined) return 'in_progress';
    const stopped = outcome === 'blocked' || outcome === 'failed' ? outcome : undefined;
    if (next.includes(task)) return stopped ?? 'ready';
    if (outcome === 'succeeded') return 'done';
    return stopped ?? 'waiting';
  };
  const completed = record.ended === undefined && createdAt !== undefined && next.length === 0;
  const wbsCompletion = completed ? completionOf(values) : undefined;
  return {
    runId: record.runId,
    workflow: record.workflow,
    definitionDigest: record.definitionDigest,
    ...(record.subject === undefined ? {} : { subject: record.subject }),
    startedAt: record.startedAt,
    startedBy: record.startedBy,
    ...(record.ended === undefined ? {} : { ended: record.ended }),
    ...(completed ? { completed: true as const } : {}),
    ...(wbsCompletion === undefined ? {} : { wbsCompletion }),
    tasks: description.tasks.map(({ id, step }) => ({
      task: id,
      ...(step === undefined ? {} : { step }),
      status: statusOf(id),
      attempts: attemptsAt(record.attempts, id),
    })),
  };
}

function completionOf(values: unknown): PuniWbsCompletion | undefined {
  if (values === null || typeof values !== 'object' || !('wbsCompletion' in values))
    return undefined;
  const evidence = values.wbsCompletion;
  if (
    evidence === null ||
    typeof evidence !== 'object' ||
    !('pullNumber' in evidence) ||
    !('head' in evidence)
  )
    return undefined;
  const { pullNumber, head } = evidence;
  if (
    typeof pullNumber !== 'number' ||
    !Number.isSafeInteger(pullNumber) ||
    pullNumber < 1 ||
    typeof head !== 'string' ||
    !/^[a-f0-9]{40}$/u.test(head)
  )
    return undefined;
  return { pullNumber, head };
}
