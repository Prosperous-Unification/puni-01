import { isRecord, parseJson } from '@puni-monorepo/shared-checkout';
import { describeCause } from '@puni-monorepo/shared-failures';
import type { Env, SecretRef } from '@puni-monorepo/shared-service';
import type { WorkflowRequirements, WorkflowState, WorkflowStates } from './contract';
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

/** The secret reference `value` holds, or `undefined`. */
function readSecretRef(value: unknown): SecretRef | undefined {
  if (!isRecord(value)) return undefined;
  const { provider, path, field, version } = value;
  if (typeof provider !== 'string' || typeof path !== 'string') return undefined;
  if (field !== undefined && typeof field !== 'string') return undefined;
  if (version !== undefined && typeof version !== 'number') return undefined;
  return { provider, path, field, version };
}

/** The env `value` holds, or `undefined` when any part of it is not an env's. */
function readEnv(value: unknown): Env | undefined {
  if (!isRecord(value)) return undefined;
  const { host, workspace, actor, secrets, run } = value;
  if (!isRecord(host) || !isRecord(workspace) || !isRecord(actor) || !isRecord(secrets)) {
    return undefined;
  }
  const labels = readStrings(host['labels']);
  const { id, platform } = host;
  const { root } = workspace;
  const { kind, id: actorId } = actor;
  if (typeof id !== 'string' || typeof platform !== 'string' || labels === undefined) {
    return undefined;
  }
  if (typeof root !== 'string' || typeof actorId !== 'string') return undefined;
  if (kind !== 'person' && kind !== 'agent' && kind !== 'worker') return undefined;
  const refs: Record<string, SecretRef> = {};
  for (const [name, entry] of Object.entries(secrets)) {
    const ref = readSecretRef(entry);
    if (ref === undefined) return undefined;
    refs[name] = ref;
  }
  let runContext: Env['run'];
  if (run !== undefined) {
    if (!isRecord(run)) return undefined;
    const { workflow, task, attempt } = run;
    if (typeof workflow !== 'string' || typeof task !== 'string' || typeof attempt !== 'number') {
      return undefined;
    }
    runContext = { workflow, task, attempt };
  }
  return {
    host: { id, platform, labels },
    workspace: { root },
    actor: { kind, id: actorId },
    secrets: refs,
    run: runContext,
  };
}

/**
 * The {@link WorkflowStates} on the host's file system: one JSON file per run. A state that cannot
 * be read or written, or that is not a version 1 workflow state, is {@link WorkflowStateFailed};
 * creating one where a file exists is refused, so two runs never share a state file.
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
      const { workflow, outputs } = value;
      const inputs = readStrings(value['inputs']);
      const attempts = readNumbers(value['attempts']);
      const env = readEnv(value['env']);
      if (typeof workflow !== 'string') malformed(path, 'names no workflow');
      if (inputs === undefined) malformed(path, 'has inputs that are not strings by name');
      if (attempts === undefined) malformed(path, 'has attempts that are not numbers by task');
      if (env === undefined) malformed(path, 'has no valid env');
      if (!isRecord(outputs)) malformed(path, 'has no outputs by task');
      return { version: 1, workflow, inputs, env, outputs, attempts };
    },
  };
}
