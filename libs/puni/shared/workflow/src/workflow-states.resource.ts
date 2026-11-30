import { isRecord, parseJson } from '@puni-monorepo/shared-checkout';
import { describeCause } from '@puni-monorepo/shared-failures';
import { type Actor, parseEnv } from '@puni-monorepo/shared-service';
import type {
  AttemptOutcome,
  RunSubject,
  TaskAttempt,
  WbsSyncMark,
  WorkflowRequirements,
  WorkflowState,
  WorkflowStates,
} from './contract';
import { refuseWorkflow, WorkflowStateFailed } from './failures';

/** Throws {@link WorkflowStateFailed} for the state at `path`, saying what is wrong with it. */
function malformed(path: string, problem: string): never {
  throw new WorkflowStateFailed({ details: { reason: `the workflow state ${path} ${problem}` } });
}

/** The strings of `value` by key, or `undefined` when it is not an object of strings. */
function readStrings(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined;
  const strings: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== 'string') return undefined;
    strings[key] = entry;
  }
  return strings;
}

/** The actor `value` holds, or `undefined` when it is not one. */
function readActor(value: unknown): Actor | undefined {
  if (!isRecord(value)) return undefined;
  const { kind, id } = value;
  if (kind !== 'person' && kind !== 'agent' && kind !== 'worker') return undefined;
  return typeof id === 'string' ? { kind, id } : undefined;
}

const outcomes: readonly AttemptOutcome[] = ['succeeded', 'continued', 'failed', 'blocked'];

/** The attempt `value` holds, or `undefined` when it is not one. */
function readAttempt(value: unknown): TaskAttempt | undefined {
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
  };
}

/**
 * The attempts of `value` by task, or `undefined` when it is not an object of attempt lists each
 * numbered from 1 in order, with none but the last still open.
 */
function readAttempts(value: unknown): Record<string, TaskAttempt[]> | undefined {
  if (!isRecord(value)) return undefined;
  const entries: [string, TaskAttempt[]][] = [];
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
function readSyncMarks(value: unknown): Record<string, WbsSyncMark> | undefined {
  if (!isRecord(value)) return undefined;
  const entries: [string, WbsSyncMark][] = [];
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
function readSubject(value: unknown): RunSubject | undefined {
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

/**
 * The {@link WorkflowStates} on the host's file system: one JSON file per run, replaced whole on
 * each write, and a `.lock` file beside it while a step runs. A state that cannot be read or
 * written, or that is not a version 2 workflow state, is {@link WorkflowStateFailed}; creating one
 * where a file exists, or stepping a run whose lock is held, is refused.
 */
export function createWorkflowStates({ fileSystem }: WorkflowRequirements): WorkflowStates {
  function writeWith(path: string, write: () => void): void {
    try {
      write();
    } catch (cause) {
      throw new WorkflowStateFailed({
        details: { reason: `cannot write the workflow state ${path}: ${describeCause(cause)}` },
        cause,
      });
    }
  }
  const text = (state: WorkflowState) => `${JSON.stringify(state, null, 2)}\n`;
  return {
    create(path, state) {
      if (fileSystem.exists(path)) {
        refuseWorkflow(`the workflow state ${path} exists; give a new path to start a run`);
      }
      writeWith(path, () => {
        fileSystem.writeNew(path, text(state));
      });
    },
    write(path, state) {
      writeWith(path, () => {
        fileSystem.write(path, text(state));
      });
    },
    async locked(path, step) {
      const lock = `${path}.lock`;
      try {
        fileSystem.writeNew(lock, '');
      } catch (cause) {
        if (fileSystem.exists(lock)) {
          refuseWorkflow(
            `another step of the run ${path} holds its lock ${lock}; wait for it, or remove ${lock} if no step is running`,
          );
        }
        throw new WorkflowStateFailed({
          details: { reason: `cannot lock the workflow state ${path}: ${describeCause(cause)}` },
          cause,
        });
      }
      try {
        return await step();
      } finally {
        fileSystem.remove(lock);
      }
    },
    read(path) {
      let raw: string;
      try {
        raw = fileSystem.readText(path);
      } catch (cause) {
        throw new WorkflowStateFailed({
          details: { reason: `cannot read the workflow state ${path}: ${describeCause(cause)}` },
          cause,
        });
      }
      const parsed = parseJson(raw);
      if ('problem' in parsed) malformed(path, parsed.problem);
      const { value } = parsed;
      if (isRecord(value) && value['version'] === 1) {
        malformed(
          path,
          'is a run of an earlier puni, version 1; finish it with that puni or start a new run',
        );
      }
      if (!isRecord(value) || value['version'] !== 2) malformed(path, 'is not a version 2 state');
      const { runId, workflow, graph, definitionDigest, startedAt, outputs, again } = value;
      const inputs = readStrings(value['inputs']);
      const attempts = readAttempts(value['attempts']);
      const startedBy = readActor(value['startedBy']);
      const subject = value['subject'] === undefined ? undefined : readSubject(value['subject']);
      const env = parseEnv(value['env']);
      const wbsSync = value['wbsSync'] === undefined ? undefined : readSyncMarks(value['wbsSync']);
      if (value['wbsSync'] !== undefined && wbsSync === undefined) {
        malformed(path, 'has WBS sync marks that are not counts and flags by task');
      }
      if (typeof runId !== 'string' || runId === '') malformed(path, 'has no run id');
      if (typeof workflow !== 'string') malformed(path, 'names no workflow');
      if (typeof graph !== 'string') malformed(path, 'has no graph digest');
      if (typeof definitionDigest !== 'string') malformed(path, 'has no definition digest');
      if (typeof startedAt !== 'string') malformed(path, 'has no start instant');
      if (startedBy === undefined) malformed(path, 'names no actor who started it');
      if (value['subject'] !== undefined && subject === undefined) {
        malformed(
          path,
          'has a subject that is not a project, its revision, a work package and a work item',
        );
      }
      if (inputs === undefined) malformed(path, 'has inputs that are not strings by name');
      if (attempts === undefined)
        malformed(
          path,
          'has attempts that are not attempt lists by task, numbered from 1, only the last open',
        );
      if (env === undefined) malformed(path, 'has no valid env');
      if (!isRecord(outputs)) malformed(path, 'has no outputs by task');
      if (!isRecord(again)) malformed(path, 'has no inputs to hand out again by task');
      return {
        version: 2,
        runId,
        workflow,
        graph,
        definitionDigest,
        ...(subject === undefined ? {} : { subject }),
        startedAt,
        startedBy,
        inputs,
        env,
        outputs,
        attempts,
        again,
        ...(wbsSync === undefined ? {} : { wbsSync }),
      };
    },
  };
}
