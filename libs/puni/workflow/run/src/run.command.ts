import {
  argument,
  choice,
  constant,
  integer,
  message,
  multiple,
  object,
  option,
  optional,
  string,
} from '@optique/core';
import type { PuniRunSubject } from '@puni-monorepo/shared-workflow';
import { refuseCall } from '@puni-monorepo/shared-service';
import type { PuniWorkflowGroupCommandBindings } from './contract';
import { printAnswer } from './output.command';
import { profileOptions, readProfileChoice } from './profile-options';

/**
 * `run NAME --state FILE [--input NAME=VALUE]... [--project ID --project-revision N
 * --work-package ID --work-item ID] [--profile NAME [--profile-for HINT=NAME]...]
 * [--sandbox worktree|workspace]`: start a run
 * of a workflow, doing a work item's steps when given the subject, performing its agent tasks with
 * the host's profiles when given one.
 */
export const workflowRunParser = object({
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
  project: optional(
    option('--project', string({ metavar: 'ID' }), {
      description: message`Run for a work item of this WBS project; give the revision and item too.`,
    }),
  ),
  projectRevision: optional(
    option('--project-revision', integer({ metavar: 'N', min: 0 }), {
      description: message`The revision of the project whose steps the run does.`,
    }),
  ),
  workPackage: optional(
    option('--work-package', string({ metavar: 'ID' }), {
      description: message`The work package of the project that holds the work item.`,
    }),
  ),
  workItem: optional(
    option('--work-item', string({ metavar: 'ID' }), {
      description: message`The leaf work item whose steps the run does.`,
    }),
  ),
  ...profileOptions,
  sandbox: optional(
    option('--sandbox', choice(['worktree', 'workspace'] as const, { metavar: 'KIND' }), {
      description: message`Where the run's tasks work once it performs any: a worktree of its own, or the workspace itself.`,
    }),
  ),
});

/**
 * The subject `--project`, `--project-revision`, `--work-package` and `--work-item` give, or
 * `undefined` when none is given; some but not all of them is thrown as `PuniServiceCallRefused`.
 */
function readSubject(given: {
  readonly project: string | undefined;
  readonly projectRevision: number | undefined;
  readonly workPackage: string | undefined;
  readonly workItem: string | undefined;
}): PuniRunSubject | undefined {
  const { project, projectRevision, workPackage, workItem } = given;
  const parts = [project, projectRevision, workPackage, workItem];
  if (parts.every((part) => part === undefined)) return undefined;
  if (
    project === undefined ||
    projectRevision === undefined ||
    workPackage === undefined ||
    workItem === undefined
  ) {
    return refuseCall(
      '--project, --project-revision, --work-package and --work-item are given together or not at all',
    );
  }
  return { projectId: project, projectRevision, workPackageId: workPackage, workItemId: workItem };
}

/**
 * The inputs of `--input NAME=VALUE` options by name; a malformed or repeated one is thrown as
 * `PuniServiceCallRefused`.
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
export const workflowRunCommandBinding: PuniWorkflowGroupCommandBindings['workflow run'] = {
  input: ({
    name,
    state,
    inputs,
    project,
    projectRevision,
    workPackage,
    workItem,
    sandbox,
    ...chosen
  }) => {
    const subject = readSubject({ project, projectRevision, workPackage, workItem });
    const profileChoice = readProfileChoice(chosen);
    return {
      name,
      state,
      inputs: readInputs(inputs),
      ...(subject === undefined ? {} : { subject }),
      ...(profileChoice === undefined ? {} : { profileChoice }),
      ...(sandbox === undefined ? {} : { sandbox }),
    };
  },
  print: printAnswer,
};
