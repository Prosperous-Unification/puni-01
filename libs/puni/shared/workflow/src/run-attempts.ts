import type { Actor } from '@puni-monorepo/shared-service';
import type {
  AttemptOutcome,
  RunSubject,
  TaskAttempt,
  TaskReading,
  WorkflowAnswer,
  WorkflowState,
} from './contract';
import { own } from './definition';
import { refuseWorkflow } from './failures';

/** Refuses `subject` unless its ids are nonempty and its revision a whole number from 0. */
export function judgeSubject(subject: RunSubject | undefined): void {
  if (subject === undefined) return;
  const ids = [subject.projectId, subject.workPackageId, subject.workItemId];
  if (ids.some((id) => id.trim() === '')) {
    refuseWorkflow('a run subject needs a project id, a work package id and a work item id');
  }
  if (!Number.isSafeInteger(subject.projectRevision) || subject.projectRevision < 0) {
    refuseWorkflow(
      `the project revision ${String(subject.projectRevision)} is not a whole number from 0`,
    );
  }
}

/** Every attempt at task `id` of the run `state` holds, oldest first. */
export function attemptsAt(state: WorkflowState, id: string): readonly TaskAttempt[] {
  return own(state.attempts, id) ?? [];
}

/** The attempt at task `id` still running, or `undefined` when none is. */
export function openAttempt(state: WorkflowState, id: string): TaskAttempt | undefined {
  const last = attemptsAt(state, id).at(-1);
  return last !== undefined && last.outcome === undefined ? last : undefined;
}

/** `state` with `attempt` as the attempt at task `id` of its number, added when it is new. */
export function withAttempt(state: WorkflowState, id: string, attempt: TaskAttempt): WorkflowState {
  const kept = attemptsAt(state, id).filter((earlier) => earlier.number !== attempt.number);
  return { ...state, attempts: { ...state.attempts, [id]: [...kept, attempt] } };
}

/** `attempt` ended by `endedBy` at `endedAt` as `outcome`, with `reason` when there is one. */
export function ended(
  attempt: TaskAttempt,
  endedBy: Actor,
  endedAt: string,
  outcome: AttemptOutcome,
  reason?: string,
): TaskAttempt {
  return { ...attempt, endedAt, endedBy, outcome, ...(reason === undefined ? {} : { reason }) };
}

/** The answer `answer` for the run `state` holds, its id added. */
export function answerFor(
  state: WorkflowState,
  answer: DistributiveOmit<WorkflowAnswer, 'runId'>,
): WorkflowAnswer {
  return { runId: state.runId, ...answer };
}

/** `Omit` taken over each member of a union, so the union stays discriminated. */
type DistributiveOmit<Value, Key extends PropertyKey> = Value extends unknown
  ? Omit<Value, Key>
  : never;

/** What task `id` of the run `state` holds reads as, as {@link TaskReading} says. */
export function readingOf(state: WorkflowState, id: string, ready: readonly string[]): TaskReading {
  if (Object.hasOwn(state.outputs, id)) return 'done';
  const last = attemptsAt(state, id).at(-1);
  if (last !== undefined && last.outcome === undefined) return 'in_progress';
  if (last?.outcome === 'blocked') return 'blocked';
  if (last?.outcome === 'failed') return 'failed';
  return ready.includes(id) ? 'ready' : 'waiting';
}
