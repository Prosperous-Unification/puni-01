import { isRecord, parseJson } from '@puni-monorepo/shared-checkout';
import { describeCause } from '@puni-monorepo/shared-failures';
import { parseEnv } from '@puni-monorepo/shared-service';
import type { WorkflowRequirements, WorkflowState, WorkflowStates } from './contract';
import { refuseWorkflow, WorkflowStateFailed } from './failures';
import { readActor, readAttempts, readStrings, readSubject, readSyncMarks } from './run-readers';

/** Throws {@link WorkflowStateFailed} for the state at `path`, saying what is wrong with it. */
function malformed(path: string, problem: string): never {
  throw new WorkflowStateFailed({ details: { reason: `the workflow state ${path} ${problem}` } });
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
