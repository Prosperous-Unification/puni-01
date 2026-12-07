import { isRecord } from '@puni-monorepo/shared-checkout';
import type { PuniServiceCallActor } from '@puni-monorepo/shared-service';
import type { PuniRoundImpediment } from './agent-port';
import { impedimentReason } from './impediments';
import type { PuniGraphRunRecord, PuniRoundTryPointer, PuniTaskAttempt } from './contract';
import { refuseWorkflow, PuniRoundTimedOut, PuniTaskBlocked } from './failures';
import type { PuniGraphBlockage } from './graph-tasks';
import type { PuniEndedAttempt } from './run-spans';

/** Whether `value` is what a blocked `agentTask` pauses its run with. */
export function isBlockage(value: unknown): value is PuniGraphBlockage {
  return (
    isRecord(value) &&
    typeof value['blocked'] === 'string' &&
    isRecord(value['impediment']) &&
    typeof value['impediment']['kind'] === 'string'
  );
}

/** The task a step stopped at with an error: its attempt, why, and whether it was blocked. */
export interface PuniTaskFailureEvent {
  readonly task: string;
  readonly attempt: number;
  readonly reason: string;
  readonly blocked: boolean;
  readonly aborted: boolean;
}

/**
 * Turns one step's LangGraph task events into the attempts of `record`'s run, each started and
 * ended by `actor` at `now()`. An attempt is recorded when its task's run ends, from the instant
 * its start event came: a task paused at a hand-out keeps its open attempt, and one LangGraph only
 * replays from its saved writes on resume starts and never ends, so records nothing. An end with
 * an error ends the attempt `blocked` for `PuniTaskBlocked`, `timed_out` for `PuniRoundTimedOut`, else
 * `failed`; one with interrupts leaves
 * it open, unless one of them is a {@link PuniGraphBlockage}, which ends it `blocked` naming its
 * impediment; one with an update ends it by the reply its `agentTask` took: `failed` with the
 * reason it was refused, `continued` for a round, else `succeeded`. An attempt whose task
 * performed a round names that round's try, as the task reported it while running. Of a step
 * where several tasks threw, the failure kept is the first that is not an abort another caused.
 * Each attempt ended is kept, in the order it ended, with the key LangGraph gave the node run it
 * was, so its span can be sent.
 */
export function recordTaskEvents(
  record: PuniGraphRunRecord,
  actor: PuniServiceCallActor,
  now: () => string,
) {
  const attempts: Record<string, PuniTaskAttempt[]> = Object.fromEntries(
    Object.entries(record.attempts).map(([task, list]) => [task, [...list]]),
  );
  const paused = new Set(record.paused);
  const startedAt = new Map<string, string>();
  const rounds = new Map<string, PuniRoundTryPointer>();
  const endedNow: PuniEndedAttempt[] = [];
  let failure: PuniTaskFailureEvent | undefined;
  const listOf = (task: string) => {
    const existing = Object.hasOwn(attempts, task) ? attempts[task] : undefined;
    if (existing !== undefined) return existing;
    const created: PuniTaskAttempt[] = [];
    attempts[task] = created;
    return created;
  };
  const end = (
    task: string,
    executionKey: string | undefined,
    outcome: PuniTaskAttempt['outcome'],
    reason?: string,
    impediment?: PuniRoundImpediment,
  ) => {
    const list = listOf(task);
    const open = list.at(-1);
    if (open === undefined || open.outcome !== undefined) return open;
    const round = rounds.get(task);
    rounds.delete(task);
    const ended: PuniTaskAttempt = {
      ...open,
      endedAt: now(),
      endedBy: actor,
      outcome,
      ...(reason === undefined ? {} : { reason }),
      ...(round === undefined ? {} : { round }),
      ...(impediment === undefined ? {} : { impediment }),
    };
    list[list.length - 1] = ended;
    endedNow.push({
      task,
      attempt: ended,
      ...(executionKey === undefined ? {} : { executionKey }),
    });
    return ended;
  };
  return {
    /** Notes the round `task` performed, which its attempt names when it ends. */
    noteRound(task: string, round: PuniRoundTryPointer): void {
      rounds.set(task, round);
    },
    /** Records one task event of the stream. */
    take(event: unknown): void {
      if (!isRecord(event) || typeof event['name'] !== 'string') return;
      const task = event['name'];
      const key = typeof event['id'] === 'string' ? event['id'] : undefined;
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
        const blocked = error['name'] === PuniTaskBlocked.tag;
        const timedOut = error['name'] === PuniRoundTimedOut.tag;
        const reason = typeof error['message'] === 'string' ? error['message'] : 'the task failed';
        const outcome = blocked ? 'blocked' : timedOut ? 'timed_out' : 'failed';
        const ended = end(task, key, outcome, reason);
        const aborted = error['name'] === 'AbortError';
        if (failure === undefined || (failure.aborted && !aborted)) {
          failure = { task, attempt: ended?.number ?? list.length, reason, blocked, aborted };
        }
        return;
      }
      if (Array.isArray(interrupts) && interrupts.length > 0) {
        const blockage = interrupts
          .map((pause: unknown) => (isRecord(pause) ? pause['value'] : undefined))
          .find(isBlockage);
        if (blockage !== undefined) {
          paused.delete(task);
          end(task, key, 'blocked', impedimentReason(blockage.impediment), blockage.impediment);
          return;
        }
        paused.add(task);
        return;
      }
      paused.delete(task);
      const turns = isRecord(update) && isRecord(update['puniTurns']) ? update['puniTurns'] : {};
      const turn = Object.hasOwn(turns, task) ? turns[task] : undefined;
      if (isRecord(turn) && typeof turn['refusal'] === 'string')
        end(task, key, 'failed', turn['refusal']);
      else if (isRecord(turn) && turn['nextInput'] !== undefined) end(task, key, 'continued');
      else end(task, key, 'succeeded');
    },
    /** The attempts ended so far, in the order they ended. */
    ended: (): readonly PuniEndedAttempt[] => endedNow,
    /** The task the step stopped at with an error, if it did. */
    failure: (): PuniTaskFailureEvent | undefined => failure,
    /** The attempts by task and the paused tasks, sorted, as the run's record keeps them. */
    standing: () => ({ attempts, paused: [...paused].sort() }),
  };
}

/**
 * Refuses a reply to `task`, a task a person performs, from `actor`: from anyone but a person, and,
 * where its `open` attempt was handed to a person, from anyone but that person, by id.
 */
export function refuseAnotherPerson(
  task: string,
  open: PuniTaskAttempt | undefined,
  actor: PuniServiceCallActor,
): void {
  if (actor.kind !== 'person') {
    refuseWorkflow(`the task ${task} is a person's to answer, not the ${actor.kind} ${actor.id}'s`);
  }
  if (open?.actor.kind === 'person' && open.actor.id !== actor.id) {
    refuseWorkflow(
      `the task ${task} was handed to the person ${open.actor.id}, not to ${actor.id}`,
    );
  }
}
