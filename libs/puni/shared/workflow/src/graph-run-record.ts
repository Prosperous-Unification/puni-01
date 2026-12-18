import { isRecord } from '@puni-monorepo/shared-checkout';
import { parseEnv } from '@puni-monorepo/shared-service';
import type { PuniGraphRunRecord } from './contract';
import { PuniWorkflowStateFailed } from './failures';
import type { PuniGraphTicket } from './graph-tasks';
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

export function throwMalformedRunRecord(path: string, problem: string): never {
  throw new PuniWorkflowStateFailed({ details: { reason: `the run kept in ${path} ${problem}` } });
}

/** A version 4 record, from before run digests, reads as one with none; a version 3 one, from before profiles, as one that chose none. */
export function readRecord(value: unknown, path: string): PuniGraphRunRecord {
  if (!isRecord(value) || ![3, 4, 5].includes(Number(value['version']))) {
    throwMalformedRunRecord(path, 'is not a version 3, 4 or 5 run record');
  }
  const { runId, workflow, definitionDigest, runDigest, startedAt, paused } = value;
  if (runDigest !== undefined && (value['version'] !== 5 || typeof runDigest !== 'string')) {
    throwMalformedRunRecord(path, "has a run digest that is not a version 5 record's text");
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
    throwMalformedRunRecord(path, 'has a malformed profile choice');
  }
  if (value['profileChanges'] !== undefined && profileChanges === undefined) {
    throwMalformedRunRecord(path, 'has malformed profile changes');
  }
  const { sandboxKind, startCommit } = value;
  if (
    startCommit !== undefined &&
    (typeof startCommit !== 'string' || !/^[0-9a-f]{40,64}$/u.test(startCommit))
  ) {
    throwMalformedRunRecord(path, 'has a start commit that is not the full hash of one');
  }
  if (sandboxKind !== undefined && sandboxKind !== 'worktree' && sandboxKind !== 'workspace') {
    throwMalformedRunRecord(path, 'names a sandbox that is not worktree or workspace');
  }
  const ended = value['ended'] === undefined ? undefined : readRunEnd(value['ended']);
  if (value['ended'] !== undefined && (value['version'] !== 5 || ended === undefined)) {
    throwMalformedRunRecord(path, "has an end that is not a version 5 record's end of a run");
  }
  const sandbox = value['sandbox'] === undefined ? undefined : readSandbox(value['sandbox']);
  if (value['sandbox'] !== undefined && sandbox === undefined) {
    throwMalformedRunRecord(path, 'has a malformed sandbox');
  }
  if (typeof runId !== 'string' || typeof workflow !== 'string')
    throwMalformedRunRecord(path, 'names no run or workflow');
  if (typeof definitionDigest !== 'string' || typeof startedAt !== 'string') {
    throwMalformedRunRecord(path, 'has no definition digest or start instant');
  }
  if (startedBy === undefined || inputs === undefined || env === undefined) {
    throwMalformedRunRecord(path, 'has no valid starter, inputs or env');
  }
  if (attempts === undefined)
    throwMalformedRunRecord(path, 'has attempts that are not attempt lists by task');
  if (!Array.isArray(paused) || !paused.every((task) => typeof task === 'string')) {
    throwMalformedRunRecord(path, 'has paused tasks that are not task ids');
  }
  if (value['subject'] !== undefined && subject === undefined)
    throwMalformedRunRecord(path, 'has a malformed subject');
  if (value['wbsSync'] !== undefined && wbsSync === undefined)
    throwMalformedRunRecord(path, 'has malformed WBS marks');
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

export function isTicket(value: unknown): value is PuniGraphTicket {
  return (
    isRecord(value) &&
    typeof value['task'] === 'string' &&
    (value['performer'] === 'agent' || value['performer'] === 'person') &&
    typeof value['instructions'] === 'string' &&
    isRecord(value['replySchema'])
  );
}

/** Read the run and its pinned build checkpoint in a single read-only snapshot.
 * Opening a predecessor must never initialize, migrate or create its state store. */
export function buildRecordAt(
  path: string,
  snapshot: { readonly runId: string; readonly record: unknown; readonly checkpoint: unknown },
) {
  const record = readRecord(snapshot.record, path);
  if (record.runId !== snapshot.runId)
    throwMalformedRunRecord(path, 'has conflicting run identities');
  const values = snapshot.checkpoint;
  const channels = isRecord(values) ? values['channel_values'] : undefined;
  const plan = isRecord(channels) ? channels['plan'] : undefined;
  const inputs = isRecord(channels) ? channels['puniInputs'] : undefined;
  return {
    runId: record.runId,
    workflow: record.workflow,
    startedAt: record.startedAt,
    workspace: record.sandbox?.directory ?? record.env.workspace.root,
    journal: record.inputs['journal'],
    digest:
      isRecord(plan) &&
      isRecord(inputs) &&
      inputs['plan'] === record.inputs['plan'] &&
      inputs['journal'] === record.inputs['journal']
        ? plan['digest']
        : undefined,
    endedAt: record.ended?.at,
  };
}
