import { isRecord, parseJson } from '@puni-monorepo/shared-checkout';
import { describeCause } from '@puni-monorepo/shared-failures';
import { parseEnv } from '@puni-monorepo/shared-service';
import type { TaskFailure, WorkflowRequirements, WorkflowState, WorkflowStates } from './contract';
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

/** The numbers of `value` by key, or `undefined` when it is not an object of numbers. */
function readNumbers(value: unknown): Record<string, number> | undefined {
  if (!isRecord(value)) return undefined;
  const numbers: Record<string, number> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== 'number') return undefined;
    numbers[key] = entry;
  }
  return numbers;
}

/** The failures of `value` by task, or `undefined` when it is not an object of failures. */
function readFailures(value: unknown): Record<string, TaskFailure> | undefined {
  if (!isRecord(value)) return undefined;
  const failures: Record<string, TaskFailure> = {};
  for (const [task, entry] of Object.entries(value)) {
    if (!isRecord(entry)) return undefined;
    const { attempt, reason } = entry;
    if (typeof attempt !== 'number' || typeof reason !== 'string') return undefined;
    failures[task] = { attempt, reason };
  }
  return failures;
}

/**
 * The {@link WorkflowStates} on the host's file system: one JSON file per run, replaced whole on
 * each write, and a `.lock` file beside it while a step runs. A state that cannot be read or
 * written, or that is not a version 1 workflow state, is {@link WorkflowStateFailed}; creating one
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
      if (!isRecord(value) || value['version'] !== 1) malformed(path, 'is not a version 1 state');
      const { workflow, graph, outputs, again } = value;
      const inputs = readStrings(value['inputs']);
      const attempts = readNumbers(value['attempts']);
      const failures = readFailures(value['failures']);
      const env = parseEnv(value['env']);
      if (typeof workflow !== 'string') malformed(path, 'names no workflow');
      if (typeof graph !== 'string') malformed(path, 'has no graph digest');
      if (inputs === undefined) malformed(path, 'has inputs that are not strings by name');
      if (attempts === undefined) malformed(path, 'has attempts that are not numbers by task');
      if (failures === undefined) malformed(path, 'has failures that are not attempts and reasons');
      if (env === undefined) malformed(path, 'has no valid env');
      if (!isRecord(outputs)) malformed(path, 'has no outputs by task');
      if (!isRecord(again)) malformed(path, 'has no inputs to hand out again by task');
      return { version: 1, workflow, graph, inputs, env, outputs, attempts, again, failures };
    },
  };
}
