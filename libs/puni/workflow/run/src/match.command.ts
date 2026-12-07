import { argument, constant, message, object, option, optional, string } from '@optique/core';
import type { PuniWorkflowGroupCommandBindings } from './contract';

/**
 * `match NAME --step-manifest FILE [--work-item-type ID]`: match a workflow's steps to those
 * a leaf of the platform's WBS resolves.
 */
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

/** Prints the match as JSON; it returns 0 when the steps match and 1 when they do not. */
export const workflowMatchCommandBinding: PuniWorkflowGroupCommandBindings['workflow match'] = {
  input: ({ name, stepManifest, workItemType }) => ({
    name,
    stepManifest,
    ...(workItemType === undefined ? {} : { workItemType }),
  }),
  print(match, io) {
    io.stdout(`${JSON.stringify(match)}\n`);
    return match.matches ? 0 : 1;
  },
};
