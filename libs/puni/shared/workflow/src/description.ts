import type {
  DescribedStep,
  DescribedTask,
  WorkflowDefinition,
  WorkflowDescription,
  WorkflowTask,
} from './contract';
import { own } from './definition';
import { sha256 } from './sha256';

/** `value` as JSON with every object's keys sorted, so equal values have equal text. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, member: unknown) =>
    typeof member === 'object' && member !== null && !Array.isArray(member)
      ? Object.fromEntries(
          Object.entries(member).sort(([left], [right]) => (left < right ? -1 : 1)),
        )
      : member,
  );
}

/** The tasks of `definition` by id in an order where each comes after those it needs, ties by id. */
function orderTasks<Sdk>(definition: WorkflowDefinition<Sdk>): string[] {
  const remaining = new Map(
    Object.entries(definition.tasks).map(([id, task]) => [id, new Set(task.needs ?? [])]),
  );
  const ordered: string[] = [];
  while (remaining.size > 0) {
    const ready = [...remaining]
      .filter(([, needs]) => [...needs].every((need) => ordered.includes(need)))
      .map(([id]) => id)
      .sort();
    const [first] = ready;
    if (first === undefined) break;
    ordered.push(first);
    remaining.delete(first);
  }
  return ordered;
}

/** `task` of `id` as {@link DescribedTask} describes it. */
function describeTask<Sdk>(id: string, task: WorkflowTask<Sdk>): DescribedTask {
  const needs = [...(task.needs ?? [])].sort();
  const step =
    task.step === undefined ? {} : { step: { code: task.step.code, title: task.step.title } };
  if ('run' in task) return { id, kind: 'run', needs, ...step };
  return {
    id,
    kind: 'agent',
    performer: task.agent.performer ?? 'agent',
    needs,
    ...step,
    instructionsSha256: sha256(task.agent.instructions),
    replySchema: task.agent.reply.schema,
  };
}

/**
 * The codes of the steps the task `id` comes after: for each task it needs, that task's step, or,
 * when it does none, the steps that task comes after.
 */
function stepsBefore<Sdk>(definition: WorkflowDefinition<Sdk>, id: string): Set<string> {
  const codes = new Set<string>();
  for (const need of own(definition.tasks, id)?.needs ?? []) {
    const code = own(definition.tasks, need)?.step?.code;
    if (code !== undefined) codes.add(code);
    else for (const before of stepsBefore(definition, need)) codes.add(before);
  }
  return codes;
}

/** Whether the step `later` comes after the step `earlier`, directly or through other tasks. */
function comesAfter<Sdk>(definition: WorkflowDefinition<Sdk>, later: string, earlier: string) {
  const task = Object.keys(definition.tasks).find(
    (id) => own(definition.tasks, id)?.step?.code === later,
  );
  if (task === undefined) return false;
  const seen = new Set<string>();
  const pending = [...(own(definition.tasks, task)?.needs ?? [])];
  for (let need = pending.pop(); need !== undefined; need = pending.pop()) {
    if (seen.has(need)) continue;
    seen.add(need);
    if (own(definition.tasks, need)?.step?.code === earlier) return true;
    pending.push(...(own(definition.tasks, need)?.needs ?? []));
  }
  return false;
}

/**
 * `definition` as data, as {@link WorkflowDescription} says, without running any of its tasks.
 * Its graph is taken as `readWorkflowDefinition` has checked it: every need a task of it,
 * and no cycle.
 */
export function describeWorkflow<Sdk>(definition: WorkflowDefinition<Sdk>): WorkflowDescription {
  const order = orderTasks(definition);
  const tasks = order.flatMap((id) => {
    const task = own(definition.tasks, id);
    return task === undefined ? [] : [describeTask(id, task)];
  });
  const stepOrder = tasks.flatMap((task) => (task.step === undefined ? [] : [task.step.code]));
  const steps: DescribedStep[] = tasks.flatMap((task) => {
    if (task.step === undefined) return [];
    const direct = [...stepsBefore(definition, task.id)];
    const after = direct
      .filter((code) => !direct.some((other) => comesAfter(definition, other, code)))
      .sort((left, right) => stepOrder.indexOf(left) - stepOrder.indexOf(right));
    return [{ code: task.step.code, title: task.step.title, task: task.id, after }];
  });
  const described = {
    name: definition.name,
    description: definition.description,
    inputs: definition.inputs,
    tasks,
    steps,
  };
  return { ...described, digest: sha256(canonicalJson(described)) };
}
