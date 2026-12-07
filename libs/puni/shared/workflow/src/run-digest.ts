import type { PuniDescribedSubgraph, PuniDescribedTask, PuniWorkflowDescription } from './contract';
import { canonicalJson } from './graph-description';
import { sha256 } from './sha256';

/** `task` without its wording: its step's title and its instructions, inside a subgraph too. */
function taskWithoutWording(task: PuniDescribedTask): unknown {
  const { id, kind, performer, needs, step, replySchema, pin, profileHint, inside } = task;
  return {
    id,
    kind,
    ...(performer === undefined ? {} : { performer }),
    needs,
    ...(step === undefined ? {} : { step: step.code }),
    ...(replySchema === undefined ? {} : { replySchema }),
    ...(pin === undefined ? {} : { pin }),
    ...(profileHint === undefined ? {} : { profileHint }),
    ...(inside === undefined ? {} : { inside: insideWithoutWording(inside) }),
  };
}

/** `inside` without the wording of its tasks. */
function insideWithoutWording(inside: PuniDescribedSubgraph): unknown {
  return { ...inside, tasks: inside.tasks.map(taskWithoutWording) };
}

/**
 * The digest of what a run of `description`'s workflow depends on: the SHA-256 of its name, its
 * inputs' names and whether each is optional, its tasks with their kinds, performers, needs, step
 * codes, reply schemas, pins and hints, inside a subgraph too, its routes, joins and revision. It
 * leaves out the wording (the description, the inputs' descriptions, step titles and instructions),
 * so rewording a workflow leaves its runs in flight going on.
 */
export function runDigestOf(description: PuniWorkflowDescription): string {
  return sha256(
    canonicalJson({
      name: description.name,
      inputs: Object.fromEntries(
        Object.entries(description.inputs).map(([name, input]) => [name, input.optional === true]),
      ),
      tasks: description.tasks.map(taskWithoutWording),
      routes: description.routes ?? [],
      ...(description.joins === undefined ? {} : { joins: description.joins }),
      ...(description.revision === undefined ? {} : { revision: description.revision }),
    }),
  );
}
