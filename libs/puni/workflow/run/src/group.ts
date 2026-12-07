import { command, map, message, optional, or } from '@optique/core';
import type { PuniHelpRequest } from '@puni-monorepo/shared-command';
import type { PuniWorkflowRunCommands } from './contract';
import { cancelParser, workflowCancelCommand } from './cancel.command';
import { describeParser, workflowDescribeCommand } from './describe.command';
import { listParser, workflowListCommand } from './list.command';
import { matchParser, workflowMatchCommand } from './match.command';
import { nextParser, workflowNextCommand } from './next.command';
import { runParser, workflowRunCommand } from './run.command';
import { statusParser, workflowStatusCommand } from './status.command';
import { syncParser, workflowSyncCommand } from './sync.command';
import { submitParser, workflowSubmitCommand } from './submit.command';

const helpRequest: PuniHelpRequest = { kind: 'help', path: [] };

/**
 * The `workflow` group, parsed after its name: `list`, `describe`, `match`, `run`, `next`,
 * `submit`, `sync`, `status` and `cancel`. A bare
 * `workflow` yields a request to print the group's help.
 */
export const workflowParser = map(
  optional(
    or(
      command('list', listParser, { brief: message`List the workflows this puni can run.` }),
      command('run', runParser, { brief: message`Start a run of a workflow.` }),
      command('next', nextParser, { brief: message`Continue a run as far as it can go.` }),
      command('submit', submitParser, {
        brief: message`Give an agent task of a run its reply.`,
        description: message`Give an agent task of a run its reply. A task a person performs takes a reply only from a person, and only from the person it was handed to, by the id PUNI_ACTOR or the user name gives. puni cannot tell whether a person is at the keyboard: a terminal or a user name is the same for an agent's shell. So the caller counts as an agent unless PUNI_ACTOR_KIND says person (or worker); a person answering their own task sets PUNI_ACTOR_KIND=person.`,
      }),
      command('sync', syncParser, {
        brief: message`Post what a run has done to its WBS work item.`,
      }),
      command('status', statusParser, {
        brief: message`Report a run's tasks and attempts, changing nothing.`,
      }),
      command('cancel', cancelParser, {
        brief: message`Cancel a run for good, and remove its worktree.`,
      }),
      command('describe', describeParser, {
        brief: message`Describe a workflow as data: its tasks and WBS steps.`,
      }),
      command('match', matchParser, {
        brief: message`Match a workflow's steps to a WBS step manifest.`,
      }),
    ),
  ),
  (parsed) => parsed ?? helpRequest,
);

/** The commands of the workflow group, by command path. */
export const workflowRunCommands: PuniWorkflowRunCommands = {
  'workflow list': workflowListCommand,
  'workflow run': workflowRunCommand,
  'workflow next': workflowNextCommand,
  'workflow submit': workflowSubmitCommand,
  'workflow sync': workflowSyncCommand,
  'workflow status': workflowStatusCommand,
  'workflow cancel': workflowCancelCommand,
  'workflow describe': workflowDescribeCommand,
  'workflow match': workflowMatchCommand,
};
