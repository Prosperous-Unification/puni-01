import { isRecord } from '@puni-monorepo/shared-checkout';
import type { Actor } from '@puni-monorepo/shared-service';
import type { GraphRunRecord, TaskAttempt } from './contract';
import { TaskBlocked } from './failures';

/** The task a step stopped at with an error: its attempt, why, and whether it was blocked. */
export interface TaskFailureEvent {
  readonly task: string;
  readonly attempt: number;
  readonly reason: string;
  readonly blocked: boolean;
}

/**
 * Turns one step's LangGraph task events into the attempts of `record`'s run, each started and
 * ended by `actor` at `now()`. An attempt is recorded when its task's run ends, from the instant
 * its start event came: a task paused at a hand-out keeps its open attempt, and one LangGraph only
 * replays from its saved writes on resume starts and never ends, so records nothing. An end with
 * an error ends the attempt `blocked` for `TaskBlocked`, else `failed`; one with interrupts leaves
 * it open; one with an update ends it by the reply its `agentTask` took: `failed` with the reason
 * it was refused, `continued` for a round, else `succeeded`.
 */
export function recordTaskEvents(record: GraphRunRecord, actor: Actor, now: () => string) {
  const attempts: Record<string, TaskAttempt[]> = Object.fromEntries(
    Object.entries(record.attempts).map(([task, list]) => [task, [...list]]),
  );
  const paused = new Set(record.paused);
  const startedAt = new Map<string, string>();
  let failure: TaskFailureEvent | undefined;
  const listOf = (task: string) => {
    const existing = Object.hasOwn(attempts, task) ? attempts[task] : undefined;
    if (existing !== undefined) return existing;
    const created: TaskAttempt[] = [];
    attempts[task] = created;
    return created;
  };
  const end = (task: string, outcome: TaskAttempt['outcome'], reason?: string) => {
    const list = listOf(task);
    const open = list.at(-1);
    if (open === undefined || open.outcome !== undefined) return open;
    const ended: TaskAttempt = {
      ...open,
      endedAt: now(),
      endedBy: actor,
      outcome,
      ...(reason === undefined ? {} : { reason }),
    };
    list[list.length - 1] = ended;
    return ended;
  };
  return {
    /** Records one task event of the stream. */
    take(event: unknown): void {
      if (!isRecord(event) || typeof event['name'] !== 'string') return;
      const task = event['name'];
      if ('triggers' in event) {
        if (!startedAt.has(task)) startedAt.set(task, now());
        return;
      }
      const list = listOf(task);
      if (!(paused.has(task) && list.at(-1)?.outcome === undefined)) {
        list.push({ number: list.length + 1, startedAt: startedAt.get(task) ?? now(), actor });
      }
      startedAt.delete(task);
      const { error, interrupts } = event;
      const update = event['result'];
      if (isRecord(error)) {
        paused.delete(task);
        const blocked = error['name'] === TaskBlocked.tag;
        const reason = typeof error['message'] === 'string' ? error['message'] : 'the task failed';
        const ended = end(task, blocked ? 'blocked' : 'failed', reason);
        failure = { task, attempt: ended?.number ?? list.length, reason, blocked };
        return;
      }
      if (Array.isArray(interrupts) && interrupts.length > 0) {
        paused.add(task);
        return;
      }
      paused.delete(task);
      const turns = isRecord(update) && isRecord(update['puniTurns']) ? update['puniTurns'] : {};
      const turn = Object.hasOwn(turns, task) ? turns[task] : undefined;
      if (isRecord(turn) && typeof turn['refusal'] === 'string')
        end(task, 'failed', turn['refusal']);
      else if (isRecord(turn) && turn['nextInput'] !== undefined) end(task, 'continued');
      else end(task, 'succeeded');
    },
    /** The task the step stopped at with an error, if it did. */
    failure: (): TaskFailureEvent | undefined => failure,
    /** The attempts by task and the paused tasks, sorted, as the run's record keeps them. */
    standing: () => ({ attempts, paused: [...paused].sort() }),
  };
}
