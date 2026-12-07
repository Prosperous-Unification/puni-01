import type { PuniCatalogedWorkflow, PuniGraphWorkflowEngine } from './contract';
import { describeGraphWorkflow, type PuniGraphWorkflow } from './graph-description';
import { refuseWorkflow } from './failures';
import type { PuniWorkflowHeading } from './workflow-heading';

/**
 * The workflow on LangGraph `workflow` bound to `engine` and the SDK `puni` it runs over, as the
 * workflow commands take any workflow. Describing one puni cannot read is refused naming why.
 */
export function catalogGraphWorkflow<Sdk>(
  engine: PuniGraphWorkflowEngine,
  workflow: PuniGraphWorkflow<Sdk>,
  puni: Sdk,
): PuniCatalogedWorkflow {
  return {
    name: workflow.name,
    description: workflow.description,
    inputs: workflow.inputs,
    start: (start) => engine.start(workflow, puni, start),
    next: (env, state, options) => engine.next(workflow, puni, env, state, options),
    submit: (env, submission, options) => engine.submit(workflow, puni, env, submission, options),
    report: (env, state) => engine.report(workflow, puni, env, state),
    syncToWbs: (env, state, target) => engine.syncToWbs(workflow, puni, env, state, target),
    cancel: (env, state, reason, options) =>
      engine.cancel(workflow, puni, env, state, reason, options),
    describe: () => {
      const read = describeGraphWorkflow(workflow, puni);
      return 'problem' in read ? refuseWorkflow(read.problem) : read.description;
    },
  };
}

/**
 * A workflow listed by `heading` alone, whose cataloged workflow `open` makes only when it is
 * first used (started, continued, reported or described) and keeps from then on. Listing it
 * runs nothing `open` would run.
 */
export function catalogOnUse(
  heading: PuniWorkflowHeading,
  open: () => PuniCatalogedWorkflow,
): PuniCatalogedWorkflow {
  let opened: PuniCatalogedWorkflow | undefined;
  const use = (): PuniCatalogedWorkflow => (opened ??= open());
  return {
    name: heading.name,
    description: heading.description,
    inputs: heading.inputs,
    start: (start) => use().start(start),
    next: (env, state, options) => use().next(env, state, options),
    submit: (env, submission, options) => use().submit(env, submission, options),
    report: (env, state) => use().report(env, state),
    syncToWbs: (env, state, target) => use().syncToWbs(env, state, target),
    cancel: (env, state, reason, options) => use().cancel(env, state, reason, options),
    describe: () => use().describe(),
  };
}
