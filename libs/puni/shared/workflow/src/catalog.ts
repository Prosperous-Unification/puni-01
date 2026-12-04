import type { CatalogedWorkflow, GraphWorkflowEngine } from './contract';
import { describeGraphWorkflow, type GraphWorkflow } from './graph-description';
import { refuseWorkflow } from './failures';

/**
 * The workflow on LangGraph `workflow` bound to `engine` and the SDK `puni` it runs over, as the
 * workflow commands take any workflow. Describing one puni cannot read is refused naming why.
 */
export function catalogGraphWorkflow<Sdk>(
  engine: GraphWorkflowEngine,
  workflow: GraphWorkflow<Sdk>,
  puni: Sdk,
): CatalogedWorkflow {
  return {
    name: workflow.name,
    description: workflow.description,
    inputs: workflow.inputs,
    start: (start) => engine.start(workflow, puni, start),
    next: (env, state, options) => engine.next(workflow, puni, env, state, options),
    submit: (env, submission, options) => engine.submit(workflow, puni, env, submission, options),
    report: (env, state) => engine.report(workflow, puni, env, state),
    syncToWbs: (env, state, target) => engine.syncToWbs(workflow, puni, env, state, target),
    cancel: (env, state, reason) => engine.cancel(workflow, puni, env, state, reason),
    describe: () => {
      const read = describeGraphWorkflow(workflow, puni);
      return 'problem' in read ? refuseWorkflow(read.problem) : read.description;
    },
  };
}
