import type {
  CatalogedWorkflow,
  GraphWorkflowEngine,
  WorkflowDefinition,
  WorkflowEngine,
} from './contract';
import { describeWorkflow } from './description';
import { describeGraphWorkflow, type GraphWorkflow } from './graph-description';
import { refuseWorkflow } from './failures';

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
    report: (env, state) => Promise.resolve(engine.report(definition, env, state)),
    syncToWbs: (env, state, target) => engine.syncToWbs(definition, env, state, target),
    describe: () => describeWorkflow(definition),
  };
}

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
    next: (env, state) => engine.next(workflow, puni, env, state),
    submit: (env, submission) => engine.submit(workflow, puni, env, submission),
    report: (env, state) => engine.report(workflow, puni, env, state),
    syncToWbs: (env, state, target) => engine.syncToWbs(workflow, puni, env, state, target),
    describe: () => {
      const read = describeGraphWorkflow(workflow, puni);
      return 'problem' in read ? refuseWorkflow(read.problem) : read.description;
    },
  };
}
