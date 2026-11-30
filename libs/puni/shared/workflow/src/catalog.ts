import type { CatalogedWorkflow, WorkflowDefinition, WorkflowEngine } from './contract';
import { describeWorkflow } from './description';

/** `definition` bound to `engine` and the SDK `puni` it runs over. */
export function catalogWorkflow<Sdk>(
  engine: WorkflowEngine,
  definition: WorkflowDefinition<Sdk>,
  puni: Sdk,
): CatalogedWorkflow {
  return {
    name: definition.name,
    description: definition.description,
    inputs: definition.inputs,
    start: (start) => engine.start(definition, puni, start),
    next: (env, state) => engine.next(definition, puni, env, state),
    submit: (env, submission) => engine.submit(definition, puni, env, submission),
    report: (env, state) => engine.report(definition, env, state),
    syncToWbs: (env, state, target) => engine.syncToWbs(definition, env, state, target),
    describe: () => describeWorkflow(definition),
  };
}
