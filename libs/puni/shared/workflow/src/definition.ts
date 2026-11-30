import {
  discoverValidateAndCaptureDag,
  materializeMultiEntryDagInputFromRecordCatalog,
} from 'configurable-tree-traversal';
import type { WorkflowDefinition } from './contract';
import { refuseWorkflow } from './failures';

/** The value `record` holds under `key` itself, never one it inherits, such as `constructor`. */
export function own<Value>(
  record: Readonly<Record<string, Value>>,
  key: string,
): Value | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

/** Whether `value` is an object that is not an array. */
function isObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The longest step code the platform holds. */
const stepCodeMaxLength = 32;

/**
 * Whether `code` can be a platform step code: a lower-case letter, then lower-case letters,
 * digits or hyphens, at most {@link stepCodeMaxLength} in all, and not `s<digits>` or
 * `s<digits>-…`, which the platform keeps for ordinal references.
 */
export function isStepCode(code: string): boolean {
  return (
    code.length <= stepCodeMaxLength &&
    /^[a-z][a-z0-9-]*$/u.test(code) &&
    !/^s[0-9]+(-|$)/u.test(code)
  );
}

/** What is wrong with `step` as the step of task `id`, or `undefined` when nothing is. */
function judgeStep(id: string, step: unknown): string | undefined {
  if (step === undefined) return undefined;
  if (!isObject(step)) return `task ${id} has a step that is not an object`;
  const { code, title } = step;
  if (typeof code !== 'string' || !isStepCode(code)) {
    return `task ${id} has the step code ${String(code)}, which is not a lower-case letter then lower-case letters, digits or hyphens, at most 32 in all, or is an ordinal s<digits>`;
  }
  if (typeof title !== 'string' || title.trim() === '')
    return `task ${id} has a step without a title`;
  return undefined;
}

/** What is wrong with `task` as a task of a workflow, or `undefined` when nothing is. */
function judgeTask(id: string, task: unknown): string | undefined {
  if (!isObject(task)) return `task ${id} is not an object`;
  const { needs, run, agent, step } = task;
  if (
    needs !== undefined &&
    !(Array.isArray(needs) && needs.every((need) => typeof need === 'string'))
  ) {
    return `task ${id} has needs that are not task ids`;
  }
  const stepProblem = judgeStep(id, step);
  if (stepProblem !== undefined) return stepProblem;
  if (typeof run === 'function')
    return agent === undefined ? undefined : `task ${id} both runs and asks an agent`;
  if (!isObject(agent)) return `task ${id} neither runs nor asks an agent`;
  const { performer, instructions, input, reply } = agent;
  if (performer !== undefined && performer !== 'agent' && performer !== 'person') {
    return `task ${id} has the performer ${JSON.stringify(performer)}, not agent or person`;
  }
  if (typeof instructions !== 'string') return `task ${id} has no instructions for its agent`;
  if (typeof input !== 'function') return `task ${id} has no input for its agent`;
  if (!isObject(reply) || !isObject(reply['schema'])) return `task ${id} has no reply schema`;
  if (reply['judge'] !== undefined && typeof reply['judge'] !== 'function') {
    return `task ${id} has a judge that is not a function`;
  }
  return undefined;
}

/**
 * What is wrong with the graph of `definition`, or `undefined` when nothing is: a task needing
 * one the workflow does not have, or tasks needing each other in a cycle, each named.
 */
export function judgeGraph<Sdk>(definition: WorkflowDefinition<Sdk>): string | undefined {
  const ids = Object.keys(definition.tasks);
  for (const [id, task] of Object.entries(definition.tasks)) {
    const unknown = (task.needs ?? []).filter((need) => !ids.includes(need));
    if (unknown.length > 0) {
      return `the workflow ${definition.name} task ${id} needs ${unknown.join(', ')}, which it has no task for`;
    }
  }
  const prepared = prepareGraph(definition);
  if (prepared.kind === 'valid') return undefined;
  const blocked = prepared.issues.flatMap((issue) =>
    issue.kind === 'milestoneDependencyStall'
      ? issue.diagnostics.blockedVertexPrerequisiteReports.flatMap((report) =>
          'vertexId' in report && typeof report.vertexId === 'string' ? [report.vertexId] : [],
        )
      : [],
  );
  return `the workflow ${definition.name} has tasks that need each other in a cycle: ${[...new Set(blocked)].join(', ')}; a task may need only tasks that do not need it`;
}

/** The task graph of `definition`, prepared for traversal or refused with its issues. */
export function prepareGraph<Sdk>(definition: WorkflowDefinition<Sdk>) {
  return discoverValidateAndCaptureDag(
    materializeMultiEntryDagInputFromRecordCatalog(Object.keys(definition.tasks), {
      selectVertexId: (id) => id,
      selectWorkPrerequisiteVertexIds: (id) => own(definition.tasks, id)?.needs ?? [],
    }),
  );
}

/** What is wrong with the shape of `value` as a workflow, or `undefined` when nothing is. */
function judgeShape(value: unknown): string | undefined {
  if (!isObject(value)) return 'exports no workflow by default';
  const { name, description, inputs, tasks } = value;
  if (typeof name !== 'string' || !/^[a-z][a-z0-9-]*$/u.test(name)) {
    return 'has no name of lower-case words joined by hyphens';
  }
  if (typeof description !== 'string') return `workflow ${name} has no description`;
  const described = (input: unknown) => isObject(input) && typeof input['description'] === 'string';
  if (!isObject(inputs) || !Object.values(inputs).every(described)) {
    return `workflow ${name} has inputs without a description each`;
  }
  if (!isObject(tasks)) return `workflow ${name} has no tasks`;
  const stepTasks = new Map<string, string>();
  for (const [id, task] of Object.entries(tasks)) {
    const problem = judgeTask(id, task);
    if (problem !== undefined) return `workflow ${name} ${problem}`;
    const step = isObject(task) ? task['step'] : undefined;
    if (!isObject(step) || typeof step['code'] !== 'string') continue;
    const code = step['code'];
    const other = stepTasks.get(code);
    if (other !== undefined) {
      return `workflow ${name} tasks ${other} and ${id} both do the step ${code}; a step is done by one task`;
    }
    stepTasks.set(code, id);
  }
  return undefined;
}

/** Whether `value` has the shape of a workflow, as {@link judgeShape} judges it. */
function isWorkflowShaped(value: unknown): value is WorkflowDefinition<unknown> {
  return judgeShape(value) === undefined;
}

/**
 * The workflow `value` declares, as a module of a repository's `puni-workflows` exports it by
 * default, or what is wrong with it: its shape, then its graph. Its tasks call whatever SDK the
 * host gives them, so the definition is typed over none.
 */
export function readWorkflowDefinition(
  value: unknown,
): { readonly definition: WorkflowDefinition<unknown> } | { readonly problem: string } {
  if (!isWorkflowShaped(value)) return { problem: judgeShape(value) ?? 'is not a workflow' };
  const graph = judgeGraph(value);
  return graph === undefined ? { definition: value } : { problem: graph };
}

/** The inputs of a new run of `definition`: every one it requires, and none it does not know. */
export function judgeInputs(
  definition: Pick<WorkflowDefinition<unknown>, 'name' | 'inputs'>,
  inputs: Readonly<Record<string, string>>,
): void {
  const known = Object.keys(definition.inputs);
  const unknown = Object.keys(inputs).filter((name) => !known.includes(name));
  if (unknown.length > 0) {
    refuseWorkflow(
      `the workflow ${definition.name} has no input ${unknown.join(', ')}; its inputs: ${known.join(', ') || 'none'}`,
    );
  }
  const missing = known.filter(
    (name) => own(definition.inputs, name)?.optional !== true && own(inputs, name) === undefined,
  );
  if (missing.length > 0) {
    refuseWorkflow(`the workflow ${definition.name} needs the input ${missing.join(', ')}`);
  }
}
