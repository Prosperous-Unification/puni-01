import { isRecord } from '@puni-monorepo/shared-checkout';
import type { PuniServiceCallActor } from '@puni-monorepo/shared-service';
import type { PuniRoundImpediment } from './agent-port';
import { impedimentReason } from './impediments';
import type { PuniGraphRunRecord, PuniRoundTryPointer, PuniTaskAttempt } from './contract';
import {
  refuseWorkflow,
  PuniRoundTimedOut,
  PuniTaskBlocked,
  PuniTaskVisitsSpent,
} from './failures';
import type { PuniGraphBlockage } from './graph-tasks';
import type { PuniEndedAttempt } from './run-spans';
import { describeCause, type PuniFailureReport } from '@puni-monorepo/shared-failures';
import type { PuniTaskFailureNote } from './task-failure';

export function isBlockage(value: unknown): value is PuniGraphBlockage {
  return (
    isRecord(value) &&
    typeof value['blocked'] === 'string' &&
    isRecord(value['impediment']) &&
    typeof value['impediment']['kind'] === 'string'
  );
}

/** The failure a step answers with; `report` is the full redacted report of a thrown one. */
export interface PuniTaskFailureEvent {
  readonly task: string;
  readonly attempt: number;
  readonly reason: string;
  readonly blocked: boolean;
  readonly aborted: boolean;
  readonly report?: PuniFailureReport | undefined;
}

/**
 * A task LangGraph only replays from saved writes starts and never ends, so records nothing. Of
 * several thrown failures, the first not caused by another's abort is kept. A failure's name,
 * reason and report are its note's when the checkpointed message names the note's report.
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
  const notes = new Map<string, PuniTaskFailureNote>();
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
    why: {
      readonly reason?: string;
      readonly impediment?: PuniRoundImpediment;
      readonly report?: PuniFailureReport | undefined;
    } = {},
  ) => {
    const { reason, impediment, report } = why;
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
      ...(report === undefined ? {} : { report }),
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
    noteRound(task: string, round: PuniRoundTryPointer): void {
      rounds.set(task, round);
    },
    noteFailure(note: PuniTaskFailureNote): void {
      notes.set(note.task, note);
    },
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
        const checkpointed = describeCause(error);
        const note = notes.get(task);
        notes.delete(task);
        const own = note !== undefined && checkpointed.includes(note.reference) ? note : undefined;
        const reason = own?.reason ?? checkpointed;
        const name = own?.name ?? error['name'];
        const report = own?.report;
        const blocked = name === PuniTaskBlocked.tag || name === PuniTaskVisitsSpent.tag;
        const timedOut = name === PuniRoundTimedOut.tag;
        const outcome = blocked ? 'blocked' : timedOut ? 'timed_out' : 'failed';
        const ended = end(task, key, outcome, { reason, report });
        const aborted = name === 'AbortError';
        if (failure === undefined || (failure.aborted && !aborted)) {
          const attempt = ended?.number ?? list.length;
          failure = { task, attempt, reason, blocked, aborted, report };
        }
        return;
      }
      if (Array.isArray(interrupts) && interrupts.length > 0) {
        const blockage = interrupts
          .map((pause: unknown) => (isRecord(pause) ? pause['value'] : undefined))
          .find(isBlockage);
        if (blockage !== undefined) {
          paused.delete(task);
          const { impediment } = blockage;
          end(task, key, 'blocked', { reason: impedimentReason(impediment), impediment });
          return;
        }
        paused.add(task);
        return;
      }
      paused.delete(task);
      const turns = isRecord(update) && isRecord(update['puniTurns']) ? update['puniTurns'] : {};
      const turn = Object.hasOwn(turns, task) ? turns[task] : undefined;
      if (isRecord(turn) && typeof turn['refusal'] === 'string')
        end(task, key, 'failed', { reason: turn['refusal'] });
      else if (isRecord(turn) && turn['nextInput'] !== undefined) end(task, key, 'continued');
      else end(task, key, 'succeeded');
    },
    ended: (): readonly PuniEndedAttempt[] => endedNow,
    failure: (): PuniTaskFailureEvent | undefined => failure,
    standing: () => ({ attempts, paused: [...paused].sort() }),
  };
}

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
