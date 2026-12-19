import { map, message, optional, or } from '@optique/core';
import { describedCommand, type PuniHelpRequest } from '@puni-monorepo/shared-command';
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

export const workflowParser = map(
  optional(
    or(
      describedCommand('list', workflowListParser, {
        brief: message`List the workflows this puni can run.`,
        description: message`Prints each workflow by name with what it does; with --json, also the inputs each takes and which are optional. Use it to find the name and inputs to give workflow run.`,
        examples: [
          { line: 'puni workflow list', says: 'Lists the workflows, one a line.' },
          {
            line: 'puni workflow list --json',
            says: 'Lists them as JSON, with their inputs.',
          },
        ],
      }),
      describedCommand('run', workflowRunParser, {
        brief: message`Start a run of a workflow.`,
        description: message`Creates the run's state file at --state, starts the workflow with its inputs and runs it as far as it can go, then prints its answer as JSON: done with its outputs, or needs_agent with the tickets of the agent tasks it waits on. With a profile it performs those tasks itself. It exits 1 when the run fails or is blocked.`,
        examples: [
          {
            line: 'puni workflow run plan --state runs/plan-1/state.sqlite --input "goal=Plan the example rollout."',
            says: 'Starts a plan run and hands out its first agent tasks.',
          },
          {
            line: 'puni workflow run build --state runs/build-1/state.sqlite --input plan=nav/plans/020-confirmed/2026-01-01-example.md --input journal=../journals/build-1',
            says: 'Starts building an accepted plan.',
          },
        ],
      }),
      describedCommand('next', workflowNextParser, {
        brief: message`Continue a run as far as it can go.`,
        description: message`Reads the run's state file, runs the tasks that are ready, and prints the answer as workflow run does. A profile given here performs the agent tasks from now on; --no-profile hands them out instead. Use it after replies are submitted, or to resume a stopped run.`,
        examples: [
          {
            line: 'puni workflow next --state runs/plan-1/state.sqlite',
            says: 'Continues the run and prints what it waits on.',
          },
          {
            line: 'puni workflow next --state runs/plan-1/state.sqlite --no-profile',
            says: 'Continues it, handing every agent task out.',
          },
        ],
      }),
      describedCommand('submit', workflowSubmitParser, {
        brief: message`Give an agent task of a run its reply.`,
        examples: [
          {
            line: 'puni workflow submit --state runs/plan-1/state.sqlite --task explore --pause p-1 --result reply.json',
            says: 'Answers the explore task with the reply in reply.json.',
          },
        ],
        description: message`Give an agent task of a run its reply. A task a person performs takes a reply only from a person, and only from the person it was handed to, by the id PUNI_ACTOR or the user name gives. puni cannot tell whether a person is at the keyboard: a terminal or a user name is the same for an agent's shell. So the caller counts as an agent unless PUNI_ACTOR_KIND says person (or worker); a person answering their own task sets PUNI_ACTOR_KIND=person.`,
      }),
      describedCommand('sync', workflowSyncParser, {
        brief: message`Post what a run has done to its WBS work item.`,
        description: message`Talks to the WBS MCP endpoint with the API key in PUNI_WBS_API_KEY and prints its report as JSON. In one call it posts the run's progress, reads the next transitions, reports a blockage, or submits completion evidence, such as a pull request and its head commit. Use it for a run started for a WBS work item.`,
        examples: [
          {
            line: 'puni workflow sync --state runs/build-1/state.sqlite --wbs-mcp-url https://wbs.example/mcp',
            says: 'Posts what the run has done to its work item.',
          },
          {
            line: 'puni workflow sync --state runs/build-1/state.sqlite --wbs-mcp-url https://wbs.example/mcp --wbs-pr 12 --wbs-head 0123456789abcdef0123456789abcdef01234567',
            says: 'Submits pull request 12 at that head commit as evidence.',
          },
        ],
      }),
      describedCommand('status', workflowStatusParser, {
        brief: message`Report a run's tasks and attempts, changing nothing.`,
        description: message`Reads the run's state file and prints, as JSON, its tasks and each one's attempts. Use it to see where a run stands without moving it on.`,
        examples: [
          {
            line: 'puni workflow status --state runs/plan-1/state.sqlite',
            says: "Prints the run's tasks and attempts.",
          },
        ],
      }),
      describedCommand('cancel', workflowCancelParser, {
        brief: message`Cancel a run for good, and remove its worktree.`,
        description: message`Ends the run whose state file is given, keeps the reason on its record, removes its worktree, and prints a report as JSON. A cancelled run cannot be continued; start a new one instead.`,
        examples: [
          {
            line: 'puni workflow cancel --state runs/plan-1/state.sqlite --reason "The goal changed."',
            says: 'Cancels the run and says why.',
          },
        ],
      }),
      describedCommand('describe', workflowDescribeParser, {
        brief: message`Describe a workflow as data: its tasks and WBS steps.`,
        description: message`Prints, as JSON, a workflow's inputs, its tasks with what each needs, and the WBS steps they make up. It starts no run; use it to see what a workflow does, or to set up its steps on the WBS platform.`,
        examples: [
          {
            line: 'puni workflow describe build',
            says: 'Prints the tasks and steps of the build workflow.',
          },
        ],
      }),
      describedCommand('match', workflowMatchParser, {
        brief: message`Match a workflow's steps to a WBS step manifest.`,
        description: message`Reads a step manifest the WBS platform exported and prints, as JSON, whether the workflow's steps match it for a leaf of the given work item type. It exits 1 when they do not match.`,
        examples: [
          {
            line: 'puni workflow match build --step-manifest steps.json',
            says: 'Checks that an untyped leaf has the steps of the build workflow.',
          },
          {
            line: 'puni workflow match build --step-manifest steps.json --work-item-type wit-1',
            says: 'Checks it for leaves of the work item type wit-1.',
          },
        ],
      }),
    ),
  ),
  (parsed) => parsed ?? helpRequest,
);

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
