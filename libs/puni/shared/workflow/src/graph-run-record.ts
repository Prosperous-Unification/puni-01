import { isRecord } from '@puni-monorepo/shared-checkout';
import { parseEnv } from '@puni-monorepo/shared-service';
import type { GraphRunRecord } from './contract';
import { WorkflowStateFailed } from './failures';
import type { GraphTicket } from './graph-tasks';
import {
  readActor,
  readAttempts,
  readProfileChanges,
  readProfileChoice,
  readRunEnd,
  readSandbox,
  readStrings,
  readSubject,
  readSyncMarks,
} from './run-readers';

/** Throws {@link WorkflowStateFailed} naming the run at `path` and what is wrong with it. */
export function malformed(path: string, problem: string): never {
  throw new WorkflowStateFailed({ details: { reason: `the run kept in ${path} ${problem}` } });
}

/**
 * The run record `value` holds, its store at `path`, refused naming what is wrong: a version 5
 * record; a version 4 one, from before run digests, read as one with none; or a version 3 one,
 * from before profiles too, read as one that chose none.
 */
export function readRecord(value: unknown, path: string): GraphRunRecord {
  if (!isRecord(value) || ![3, 4, 5].includes(Number(value['version']))) {
    malformed(path, 'is not a version 3, 4 or 5 run record');
  }
  const { runId, workflow, definitionDigest, runDigest, startedAt, paused } = value;
  if (runDigest !== undefined && (value['version'] !== 5 || typeof runDigest !== 'string')) {
    malformed(path, "has a run digest that is not a version 5 record's text");
  }
  const startedBy = readActor(value['startedBy']);
  const inputs = readStrings(value['inputs']);
  const attempts = readAttempts(value['attempts']);
  const env = parseEnv(value['env']);
  const subject = value['subject'] === undefined ? undefined : readSubject(value['subject']);
  const wbsSync = value['wbsSync'] === undefined ? undefined : readSyncMarks(value['wbsSync']);
  const profileChoice =
    value['profileChoice'] === undefined ? undefined : readProfileChoice(value['profileChoice']);
  const profileChanges =
    value['profileChanges'] === undefined ? undefined : readProfileChanges(value['profileChanges']);
  if (value['profileChoice'] !== undefined && profileChoice === undefined) {
    malformed(path, 'has a malformed profile choice');
  }
  if (value['profileChanges'] !== undefined && profileChanges === undefined) {
    malformed(path, 'has malformed profile changes');
  }
  const { sandboxKind, startCommit } = value;
  if (
    startCommit !== undefined &&
    (typeof startCommit !== 'string' || !/^[0-9a-f]{40,64}$/u.test(startCommit))
  ) {
    malformed(path, 'has a start commit that is not the full hash of one');
  }
  if (sandboxKind !== undefined && sandboxKind !== 'worktree' && sandboxKind !== 'workspace') {
    malformed(path, 'names a sandbox that is not worktree or workspace');
  }
  const ended = value['ended'] === undefined ? undefined : readRunEnd(value['ended']);
  if (value['ended'] !== undefined && (value['version'] !== 5 || ended === undefined)) {
    malformed(path, "has an end that is not a version 5 record's end of a run");
  }
  const sandbox = value['sandbox'] === undefined ? undefined : readSandbox(value['sandbox']);
  if (value['sandbox'] !== undefined && sandbox === undefined) {
    malformed(path, 'has a malformed sandbox');
  }
  if (typeof runId !== 'string' || typeof workflow !== 'string')
    malformed(path, 'names no run or workflow');
  if (typeof definitionDigest !== 'string' || typeof startedAt !== 'string') {
    malformed(path, 'has no definition digest or start instant');
  }
  if (startedBy === undefined || inputs === undefined || env === undefined) {
    malformed(path, 'has no valid starter, inputs or env');
  }
  if (attempts === undefined) malformed(path, 'has attempts that are not attempt lists by task');
  if (!Array.isArray(paused) || !paused.every((task) => typeof task === 'string')) {
    malformed(path, 'has paused tasks that are not task ids');
  }
  if (value['subject'] !== undefined && subject === undefined)
    malformed(path, 'has a malformed subject');
  if (value['wbsSync'] !== undefined && wbsSync === undefined)
    malformed(path, 'has malformed WBS marks');
  return {
    version: 5,
    runId,
    workflow,
    definitionDigest,
    ...(typeof runDigest === 'string' ? { runDigest } : {}),
    ...(subject === undefined ? {} : { subject }),
    startedAt,
    startedBy,
    inputs,
    env,
    attempts,
    paused: paused.filter((task): task is string => typeof task === 'string'),
    ...(startCommit === undefined ? {} : { startCommit }),
    ...(wbsSync === undefined ? {} : { wbsSync }),
    ...(profileChoice === undefined ? {} : { profileChoice }),
    ...(profileChanges === undefined ? {} : { profileChanges }),
    ...(sandboxKind === undefined ? {} : { sandboxKind }),
    ...(sandbox === undefined ? {} : { sandbox }),
    ...(ended === undefined ? {} : { ended }),
  };
}

/** Whether `value` is the ticket an `agentTask` pauses its run with. */
export function isTicket(value: unknown): value is GraphTicket {
  return (
    isRecord(value) &&
    typeof value['task'] === 'string' &&
    (value['performer'] === 'agent' || value['performer'] === 'person') &&
    typeof value['instructions'] === 'string' &&
    isRecord(value['replySchema'])
  );
}
