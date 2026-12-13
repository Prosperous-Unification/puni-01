import {
  argument,
  choice,
  constant,
  flag,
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
  wbsMcpUrl: optional(
    option('--wbs-mcp-url', string({ metavar: 'URL' }), {
      description: message`Claim the Step through this WBS endpoint before starting the workflow.`,
    }),
  ),
  wbsPerson: optional(
    option('--wbs-person', string({ metavar: 'ID' }), {
      description: message`The person to whom the WBS machine key belongs.`,
    }),
  ),
  wbsStep: optional(
    option('--wbs-step', string({ metavar: 'ID' }), {
      description: message`The ID of the Step configured for this workflow.`,
    }),
  ),
  wbsNext: optional(
    flag('--wbs-next', {
      description: message`Start the next ready WBS Step configured for this workflow.`,
    }),
  ),
  wbsToolCalls: optional(
    option('--wbs-tool-calls', integer({ metavar: 'N', min: 2 }), {
      description: message`Cap WBS MCP tool calls for the whole run, including receipt recovery.`,
    }),
  ),
  wbsContextTokens: optional(
    option('--wbs-context-tokens', integer({ metavar: 'N', min: 1 }), {
      description: message`Cap the WBS context delivered to this run.`,
    }),
  ),
  ...profileOptions,
  sandbox: optional(
    option('--sandbox', choice(['worktree', 'workspace'] as const, { metavar: 'KIND' }), {
      description: message`Where the run's tasks work once it performs any: a worktree of its own, or the workspace itself.`,
    }),
  ),
});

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

export const workflowRunCommandBinding: PuniWorkflowGroupCommandBindings['workflow run'] = {
  input: ({
    name,
    state,
    inputs,
    project,
    projectRevision,
    workPackage,
    workItem,
    wbsMcpUrl,
    wbsPerson,
    wbsStep,
    wbsNext,
    wbsToolCalls,
    wbsContextTokens,
    sandbox,
    ...chosen
  }) => {
    const next = wbsNext === true;
    if (
      next &&
      (project === undefined ||
        projectRevision === undefined ||
        workPackage === undefined ||
        wbsMcpUrl === undefined ||
        wbsPerson === undefined ||
        workItem !== undefined ||
        wbsStep !== undefined)
    )
      return refuseCall(
        '--wbs-next needs a project, revision, work package, WBS MCP URL and person',
      );
    const subject = next
      ? undefined
      : readSubject({ project, projectRevision, workPackage, workItem });
    const ready =
      next &&
      project !== undefined &&
      projectRevision !== undefined &&
      workPackage !== undefined &&
      wbsMcpUrl !== undefined &&
      wbsPerson !== undefined
        ? {
            mcpUrl: wbsMcpUrl,
            personId: wbsPerson,
            projectId: project,
            projectRevision,
            workPackageId: workPackage,
          }
        : undefined;
    const guarded = wbsMcpUrl !== undefined || wbsPerson !== undefined || wbsStep !== undefined;
    if (
      guarded &&
      !next &&
      (wbsMcpUrl === undefined ||
        wbsPerson === undefined ||
        wbsStep === undefined ||
        subject === undefined)
    )
      return refuseCall(
        '--wbs-mcp-url, --wbs-person and --wbs-step are given together with the work item subject',
      );
    const budget =
      wbsToolCalls === undefined && wbsContextTokens === undefined
        ? undefined
        : {
            ...(wbsToolCalls === undefined ? {} : { toolCalls: wbsToolCalls }),
            ...(wbsContextTokens === undefined ? {} : { contextTokens: wbsContextTokens }),
          };
    if (!guarded && budget !== undefined)
      return refuseCall('WBS budgets require guarded WBS dispatch');
    const profileChoice = readProfileChoice(chosen);
    return {
      name,
      state,
      inputs: readInputs(inputs),
      ...(subject === undefined ? {} : { subject }),
      ...(ready === undefined ? {} : { wbsNext: ready }),
      ...(budget === undefined ? {} : { wbsBudget: budget }),
      ...(wbsMcpUrl === undefined || wbsPerson === undefined || wbsStep === undefined
        ? {}
        : { wbs: { mcpUrl: wbsMcpUrl, personId: wbsPerson, stepId: wbsStep } }),
      ...(profileChoice === undefined ? {} : { profileChoice }),
      ...(sandbox === undefined ? {} : { sandbox }),
    };
  },
  print: printAnswer,
};
