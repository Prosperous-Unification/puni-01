import { isRecord } from '@puni-monorepo/shared-checkout';
import type { PuniServiceCallActor } from '@puni-monorepo/shared-service';
import {
  type PuniRoundImpediment,
  isImpediment,
  isProfileName,
  type PuniProfileChoice,
} from './agent-port';
import { namesOf } from './agent-profiles';
import type {
  PuniRunEnd,
  PuniAttemptOutcome,
  PuniRecordedSandbox,
  PuniProfileChange,
  PuniRoundTryPointer,
  PuniRunSubject,
  PuniTaskAttempt,
  PuniWbsSyncMark,
} from './contract';

/** The profile choice `value` holds, or `undefined` when it is not one. */
export function readProfileChoice(value: unknown): PuniProfileChoice | undefined {
  if (!isRecord(value)) return undefined;
  const { profile } = value;
  const byHint = namesOf(value['byHint'] ?? {});
  if (!isProfileName(profile) || byHint === undefined) return undefined;
  return { profile, byHint };
}

/** The profile changes `value` holds, or `undefined` when it is not a list of them. */
export function readProfileChanges(value: unknown): PuniProfileChange[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const changes: PuniProfileChange[] = [];
  for (const change of value) {
    if (!isRecord(change) || typeof change['at'] !== 'string') return undefined;
    const by = readActor(change['by']);
    const choice = change['choice'] === null ? null : readProfileChoice(change['choice']);
    if (by === undefined || choice === undefined) return undefined;
    changes.push({ at: change['at'], by, choice });
  }
  return changes;
}

/** The opened sandbox `value` holds, or `undefined` when it is not one. */
export function readSandbox(value: unknown): PuniRecordedSandbox | undefined {
  if (!isRecord(value)) return undefined;
  const { kind, directory, baseCommit, branch, openedFrom } = value;
  if ((kind !== 'worktree' && kind !== 'workspace') || typeof directory !== 'string') {
    return undefined;
  }
  if (baseCommit !== undefined && typeof baseCommit !== 'string') return undefined;
  if (branch !== undefined && typeof branch !== 'string') return undefined;
  if (openedFrom !== undefined && typeof openedFrom !== 'string') return undefined;
  return {
    kind,
    directory,
    ...(baseCommit === undefined ? {} : { baseCommit }),
    ...(branch === undefined ? {} : { branch }),
    ...(openedFrom === undefined ? {} : { openedFrom }),
  };
}

/** The round pointer `value` holds, or `undefined` when it is not one. */
function readRoundPointer(value: unknown): PuniRoundTryPointer | undefined {
  if (!isRecord(value)) return undefined;
  const { executionKey, tryNumber } = value;
  return typeof executionKey === 'string' && typeof tryNumber === 'number'
    ? { executionKey, tryNumber }
    : undefined;
}

/** The impediment `value` holds, read by its kind, or `undefined` when it names none. */
function readImpediment(value: unknown): PuniRoundImpediment | undefined {
  return isImpediment(value) ? value : undefined;
}

/** The strings of `value` by key, or `undefined` when it is not an object of strings. */
export function readStrings(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined;
  const strings: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== 'string') return undefined;
    strings[key] = entry;
  }
  return strings;
}

/** How a run ended, as `value` holds it, or `undefined` when it is not that. */
export function readRunEnd(value: unknown): PuniRunEnd | undefined {
  if (!isRecord(value)) return undefined;
  const { at, reason } = value;
  const by = readActor(value['by']);
  if (typeof at !== 'string' || typeof reason !== 'string' || by === undefined) return undefined;
  return { at, by, reason };
}

/** The actor `value` holds, or `undefined` when it is not one. */
export function readActor(value: unknown): PuniServiceCallActor | undefined {
  if (!isRecord(value)) return undefined;
  const { kind, id } = value;
  if (kind !== 'person' && kind !== 'agent' && kind !== 'worker') return undefined;
  return typeof id === 'string' ? { kind, id } : undefined;
}

const outcomes: readonly PuniAttemptOutcome[] = [
  'succeeded',
  'continued',
  'failed',
  'blocked',
  'timed_out',
  'cancelled',
];

/** The attempt `value` holds, or `undefined` when it is not one. */
export function readAttempt(value: unknown): PuniTaskAttempt | undefined {
  if (!isRecord(value)) return undefined;
  const { number, startedAt, endedAt, outcome, reason } = value;
  const actor = readActor(value['actor']);
  const endedBy = value['endedBy'] === undefined ? undefined : readActor(value['endedBy']);
  if (value['endedBy'] !== undefined && endedBy === undefined) return undefined;
  if (typeof number !== 'number' || typeof startedAt !== 'string' || actor === undefined) {
    return undefined;
  }
  if (endedAt !== undefined && typeof endedAt !== 'string') return undefined;
  if (reason !== undefined && typeof reason !== 'string') return undefined;
  const round = value['round'] === undefined ? undefined : readRoundPointer(value['round']);
  if (value['round'] !== undefined && round === undefined) return undefined;
  const impediment =
    value['impediment'] === undefined ? undefined : readImpediment(value['impediment']);
  if (value['impediment'] !== undefined && impediment === undefined) return undefined;
  const ending = outcomes.find((known) => known === outcome);
  if (outcome !== undefined && ending === undefined) return undefined;
  return {
    number,
    startedAt,
    actor,
    ...(endedAt === undefined ? {} : { endedAt }),
    ...(endedBy === undefined ? {} : { endedBy }),
    ...(ending === undefined ? {} : { outcome: ending }),
    ...(reason === undefined ? {} : { reason }),
    ...(round === undefined ? {} : { round }),
    ...(impediment === undefined ? {} : { impediment }),
  };
}

/**
 * The attempts of `value` by task, or `undefined` when it is not an object of attempt lists each
 * numbered from 1 in order, with none but the last still open.
 */
export function readAttempts(value: unknown): Record<string, PuniTaskAttempt[]> | undefined {
  if (!isRecord(value)) return undefined;
  const entries: [string, PuniTaskAttempt[]][] = [];
  for (const [task, entry] of Object.entries(value)) {
    if (!Array.isArray(entry)) return undefined;
    const read = entry.map(readAttempt);
    const valid = read.filter((attempt) => attempt !== undefined);
    if (valid.length !== read.length) return undefined;
    const ordered = valid.every(
      (attempt, at) =>
        attempt.number === at + 1 && (attempt.outcome !== undefined || at === valid.length - 1),
    );
    if (!ordered) return undefined;
    entries.push([task, valid]);
  }
  return Object.fromEntries(entries);
}

/** The sync marks of `value` by task, or `undefined` when it is not an object of them. */
export function readSyncMarks(value: unknown): Record<string, PuniWbsSyncMark> | undefined {
  if (!isRecord(value)) return undefined;
  const entries: [string, PuniWbsSyncMark][] = [];
  for (const [task, mark] of Object.entries(value)) {
    if (!isRecord(mark)) return undefined;
    const { started, ended, blocked, done } = mark;
    if (typeof started !== 'number' || typeof ended !== 'number') return undefined;
    if (typeof blocked !== 'boolean' || typeof done !== 'boolean') return undefined;
    entries.push([task, { started, ended, blocked, done }]);
  }
  return Object.fromEntries(entries);
}

/** The subject `value` holds, or `undefined` when it is not one. */
export function readSubject(value: unknown): PuniRunSubject | undefined {
  if (!isRecord(value)) return undefined;
  const { projectId, projectRevision, workPackageId, workItemId } = value;
  if (typeof projectId !== 'string' || typeof workItemId !== 'string') return undefined;
  if (typeof workPackageId !== 'string') return undefined;
  if (projectId === '' || workPackageId === '' || workItemId === '') return undefined;
  return typeof projectRevision === 'number' &&
    Number.isSafeInteger(projectRevision) &&
    projectRevision >= 0
    ? { projectId, projectRevision, workPackageId, workItemId }
    : undefined;
}
