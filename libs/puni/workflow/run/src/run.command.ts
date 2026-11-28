import { argument, constant, message, multiple, object, option, string } from '@optique/core';
import { refuseCall } from '@puni-monorepo/shared-service';
import type { WorkflowRunCommands } from './contract';
import { printAnswer } from './output.command';

/** `run NAME --state FILE [--input NAME=VALUE]...`: start a run of a workflow. */
export const runParser = object({
  kind: constant('workflow run'),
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

/**
 * The inputs of `--input NAME=VALUE` options by name; a malformed or repeated one is thrown as
 * `CallRefused`.
 */
function readInputs(options: readonly string[]): Record<string, string> {
  const inputs: Record<string, string> = {};
  for (const option of options) {
    const at = option.indexOf('=');
    const name = option.slice(0, at);
    if (at <= 0) {
      return refuseCall(`--input ${option} is not NAME=VALUE`);
    }
    if (Object.hasOwn(inputs, name)) {
      return refuseCall(`--input ${name} is given twice`);
    }
    inputs[name] = option.slice(at + 1);
  }
  return inputs;
}

/** Starts the run and prints where it stands as JSON, as {@link printAnswer} says. */
export const workflowRunCommand: WorkflowRunCommands['workflow run'] = {
  input: ({ name, state, inputs }) => ({ name, state, inputs: readInputs(inputs) }),
  print: printAnswer,
};
