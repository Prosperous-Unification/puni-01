import type {
  PuniGraphRunRecord,
  PuniTaskStatus,
  PuniWorkflowDescription,
  PuniWorkflowRunReport,
} from './contract';
import { attemptsAt } from './graph-step';

export function workflowRunReport(
  record: PuniGraphRunRecord,
  description: PuniWorkflowDescription,
  next: readonly string[],
  createdAt: string | undefined,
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
  return {
    runId: record.runId,
    workflow: record.workflow,
    definitionDigest: record.definitionDigest,
    ...(record.subject === undefined ? {} : { subject: record.subject }),
    startedAt: record.startedAt,
    startedBy: record.startedBy,
    ...(record.ended === undefined ? {} : { ended: record.ended }),
    ...(record.ended === undefined && createdAt !== undefined && next.length === 0
      ? { completed: true as const }
      : {}),
    tasks: description.tasks.map(({ id, step }) => ({
      task: id,
      ...(step === undefined ? {} : { step }),
      status: statusOf(id),
      attempts: attemptsAt(record.attempts, id),
    })),
  };
}
