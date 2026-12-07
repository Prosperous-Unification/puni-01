import { command, map, message, optional, or } from '@optique/core';
import type { PuniHelpRequest } from '@puni-monorepo/shared-command';
import type { PuniWorkflowGroupCommandBindings } from './contract';
import { workflowCancelParser, workflowCancelCommandBinding } from './cancel.command';
import { workflowDescribeParser, workflowDescribeCommandBinding } from './describe.command';
import { workflowListParser, workflowListCommandBinding } from './list.command';
import { workflowMatchParser, workflowMatchCommandBinding } from './match.command';
import { workflowNextParser, workflowNextCommandBinding } from './next.command';
import { workflowRunParser, workflowRunCommandBinding } from './run.command';
import { workflowStatusParser, workflowStatusCommandBinding } from './status.command';
import { workflowSyncParser, workflowSyncCommandBinding } from './sync.command';
import { workflowSubmitParser, workflowSubmitCommandBinding } from './submit.command';

const helpRequest: PuniHelpRequest = { kind: 'help', path: [] };

/**
 * The `workflow` group, parsed after its name: `list`, `describe`, `match`, `run`, `next`,
 * `submit`, `sync`, `status` and `cancel`. A bare
 * `workflow` yields a request to print the group's help.
 */
export const workflowParser = map(
  optional(
    or(
      command('list', workflowListParser, {
        brief: message`List the workflows this puni can run.`,
      }),
      command('run', workflowRunParser, { brief: message`Start a run of a workflow.` }),
      command('next', workflowNextParser, { brief: message`Continue a run as far as it can go.` }),
      command('submit', workflowSubmitParser, {
        brief: message`Give an agent task of a run its reply.`,
        description: message`Give an agent task of a run its reply. A task a person performs takes a reply only from a person, and only from the person it was handed to, by the id PUNI_ACTOR or the user name gives. puni cannot tell whether a person is at the keyboard: a terminal or a user name is the same for an agent's shell. So the caller counts as an agent unless PUNI_ACTOR_KIND says person (or worker); a person answering their own task sets PUNI_ACTOR_KIND=person.`,
      }),
      command('sync', workflowSyncParser, {
        brief: message`Post what a run has done to its WBS work item.`,
      }),
      command('status', workflowStatusParser, {
        brief: message`Report a run's tasks and attempts, changing nothing.`,
      }),
      command('cancel', workflowCancelParser, {
        brief: message`Cancel a run for good, and remove its worktree.`,
      }),
      command('describe', workflowDescribeParser, {
        brief: message`Describe a workflow as data: its tasks and WBS steps.`,
      }),
      command('match', workflowMatchParser, {
        brief: message`Match a workflow's steps to a WBS step manifest.`,
      }),
    ),
  ),
  (parsed) => parsed ?? helpRequest,
);

/** The commands of the workflow group, by command path. */
export const workflowGroupCommandBindings: PuniWorkflowGroupCommandBindings = {
  'workflow list': workflowListCommandBinding,
  'workflow run': workflowRunCommandBinding,
  'workflow next': workflowNextCommandBinding,
  'workflow submit': workflowSubmitCommandBinding,
  'workflow sync': workflowSyncCommandBinding,
  'workflow status': workflowStatusCommandBinding,
  'workflow cancel': workflowCancelCommandBinding,
  'workflow describe': workflowDescribeCommandBinding,
  'workflow match': workflowMatchCommandBinding,
};
