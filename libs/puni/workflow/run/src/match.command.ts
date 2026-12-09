import { puniExitCodes } from '@puni-monorepo/shared-command';
import { argument, constant, message, object, option, optional, string } from '@optique/core';
import type { PuniWorkflowGroupCommandBindings } from './contract';

export const workflowMatchParser = object({
  kind: constant('workflow match'),
  name: argument(string({ metavar: 'NAME' }), {
    description: message`The workflow to match, as workflow list names it.`,
  }),
  stepManifest: option('--step-manifest', string({ metavar: 'FILE' }), {
    description: message`Read the step manifest the platform exported from this JSON file.`,
  }),
  workItemType: optional(
    option('--work-item-type', string({ metavar: 'ID' }), {
      description: message`Match a leaf of this work item type; an untyped leaf when not given.`,
    }),
  ),
});

export const workflowMatchCommandBinding: PuniWorkflowGroupCommandBindings['workflow match'] = {
  input: ({ name, stepManifest, workItemType }) => ({
    name,
    stepManifest,
    ...(workItemType === undefined ? {} : { workItemType }),
  }),
  print(match, io) {
    io.stdout(`${JSON.stringify(match)}\n`);
    return match.matches ? puniExitCodes.done.code : puniExitCodes.failed.code;
  },
};
