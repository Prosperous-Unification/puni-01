import { argument, constant, message, multiple, object, option, string } from '@optique/core';
import type { Command } from '@puni-monorepo/shared-command';
import type { Env } from '@puni-monorepo/shared-service';
import { WorkflowRefused } from '@puni-monorepo/shared-workflow';
import type { RunRequest, WorkflowServices } from './contract';
import { reportWorkflow } from './output.command';

/** `run NAME --state FILE [--input NAME=VALUE]...`: start a run of a workflow. */
export const runParser = object({
  kind: constant('run'),
  name: argument(string({ metavar: 'NAME' }), {
    description: message`The workflow to run, as workflow list names it.`,
  }),
  state: option('--state', string({ metavar: 'FILE' }), {
    description: message`Create the run's state file at this path.`,
  }),
  inputs: multiple(
    option('--input', string({ metavar: 'NAME=VALUE' }), {
      description: message`Give the workflow the input NAME; repeat for each input.`,
    }),
  ),
});

/** The inputs of `--input NAME=VALUE` options by name; a malformed or repeated one is refused. */
function readInputs(options: readonly string[]): Record<string, string> {
  const inputs: Record<string, string> = {};
  for (const option of options) {
    const at = option.indexOf('=');
    const name = option.slice(0, at);
    if (at <= 0) {
      throw new WorkflowRefused({
        details: { reason: `--input ${option} is not NAME=VALUE` },
      });
    }
    if (name in inputs) {
      throw new WorkflowRefused({ details: { reason: `--input ${name} is given twice` } });
    }
    inputs[name] = option.slice(at + 1);
  }
  return inputs;
}

/** Starts the run and prints where it stands as JSON, as {@link reportWorkflow} says. */
export function createRunCommand({
  workflowRunService,
  serviceEnv,
}: Pick<WorkflowServices, 'workflowRunService'> & {
  readonly serviceEnv: Env;
}): Command<RunRequest> {
  return {
    run: (request, io) =>
      reportWorkflow(io, async () => {
        const { output } = await workflowRunService.run({
          input: { name: request.name, state: request.state, inputs: readInputs(request.inputs) },
          env: serviceEnv,
        });
        return JSON.stringify(output);
      }),
  };
}
