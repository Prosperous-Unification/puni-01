import {
  command,
  constant,
  type InferValue,
  map,
  message,
  object,
  optional,
  or,
} from '@optique/core';
import { adrParser } from '@puni-monorepo/burokrat-adr';
import { assessParser } from '@puni-monorepo/burokrat-assess';
import { changeParser } from '@puni-monorepo/burokrat-change';
import { checkParser } from '@puni-monorepo/burokrat-check';
import { recordParser } from '@puni-monorepo/burokrat-record';
import { repoParser } from '@puni-monorepo/burokrat-repo';
import { reviewParser } from '@puni-monorepo/burokrat-review';
import { skillsParser } from '@puni-monorepo/burokrat-skills';
import { wikiParser } from '@puni-monorepo/burokrat-wiki';
import { admissionParser } from '@puni-monorepo/dash-admission';
import { authorityParser } from '@puni-monorepo/dash-authority';
import { mcpParser } from '@puni-monorepo/dash-mcp';
import { opsParser } from '@puni-monorepo/dash-ops';
import { poolParser } from '@puni-monorepo/dash-pool';
import { progressParser as dashProgressParser } from '@puni-monorepo/dash-progress';
import { releaseParser } from '@puni-monorepo/dash-release';
import { resourcesParser } from '@puni-monorepo/dash-resources';
import { runParser } from '@puni-monorepo/dash-run';
import { inspectionParser } from '@puni-monorepo/navigator-inspection';
import { intentParser } from '@puni-monorepo/navigator-intent';
import { planParser } from '@puni-monorepo/navigator-plan';
import { progressParser as navigatorProgressParser } from '@puni-monorepo/navigator-progress';
import { researchParser } from '@puni-monorepo/navigator-research';
import type { CliProgram, HelpRequest } from '@puni-monorepo/shared-command';
import { workflowParser } from '@puni-monorepo/workflow-run';
import cliPackage from '../package.json' with { type: 'json' };

const groupHelp: HelpRequest = { kind: 'help', path: [] };

/**
 * The Navigator leaf commands, parsed after the group name. Navigator plans: it decides what to
 * do. A bare group or sub-group yields a help request, as in {@link burokratParser}.
 */
export const navigatorParser = map(
  optional(
    or(
      command('inspection', inspectionParser, {
        brief: message`Take the replies and answers of an inspection.`,
      }),
      command('intent', intentParser, { brief: message`Take the replies of an intent.` }),
      command('plan', planParser, {
        brief: message`File plans, take their replies and export them.`,
      }),
      command('research', researchParser, {
        brief: message`File research in the records repository.`,
      }),
      command('progress', navigatorProgressParser, {
        brief: message`Admit progress receipts and turn them into WBS commands.`,
      }),
    ),
  ),
  (leaf) => leaf ?? groupHelp,
);

/**
 * The Dash leaf commands, parsed after the group name. Dash executes and operates: it does what
 * was decided. A bare group or sub-group yields a help request, as in {@link burokratParser}.
 */
export const dashParser = map(
  optional(
    or(
      command('ops', opsParser, { brief: message`Reach the nodes of the inventory.` }),
      command('run', runParser, { brief: message`Record runs and their outcomes.` }),
      command('progress', dashProgressParser, {
        brief: message`Record operator progress as receipts.`,
      }),
      command('resources', resourcesParser, {
        brief: message`Manage disposable worktrees and the commands run in them.`,
      }),
      command('release', releaseParser, { brief: message`Plan and run releases of a product.` }),
      command('admission', admissionParser, {
        brief: message`Submit candidates for admission and run their checks.`,
      }),
      command('authority', authorityParser, {
        brief: message`Create, inspect and repair the authority of a repository.`,
      }),
      command('mcp', mcpParser, { brief: message`Issue credentials for the WBS MCP server.` }),
      command('pool', poolParser, { brief: message`Store the keys of agent pools.` }),
    ),
  ),
  (leaf) => leaf ?? groupHelp,
);

/**
 * The Burokrat leaf commands, parsed after the group name. Burokrat holds the rules: it judges
 * whether work was done right.
 *
 * A bare group or sub-group yields `{ kind: 'help', path }`, the sub-group path below `burokrat`
 * whose help is printed; a leaf yields its own `kind`. The group level uses `optional` rather
 * than `or` with an empty branch because Optique's help drops the brackets of an `or` whose empty
 * branch is not taken, printing a usage line that hides the bare form.
 */
export const burokratParser = map(
  optional(
    or(
      command('check', checkParser, {
        brief: message`Judge the repository against its rules.`,
      }),
      command('wiki', wikiParser, { brief: message`Print the wiki map.` }),
      command('repo', repoParser, {
        brief: message`Set up the repositories puni governs, and raise their rules pin.`,
      }),
      command('adr', adrParser, { brief: message`File architecture decision records.` }),
      command('record', recordParser, {
        brief: message`List what the records repository holds.`,
      }),
      command('change', changeParser, { brief: message`Archive finished changes.` }),
      command('skills', skillsParser, { brief: message`Manage PUNI's repository skills.` }),
      command('review', reviewParser, {
        brief: message`Review evidence against criteria and file the scored findings.`,
      }),
      command('assess', assessParser, {
        brief: message`List assessment criteria maps and assess the cost of outcomes.`,
      }),
    ),
  ),
  (leaf) => leaf ?? groupHelp,
);

/**
 * Every `puni` command line: one `command` per role group, and `workflow` beside them, whose runs
 * span the roles. A new command goes to the role its result belongs to: Navigator decides (its result is a decision about what to do), Dash does
 * (an effect on the system or a node), Burokrat judges (a verdict on whether work was done
 * right). A command whose result is two of these is two commands. Aliases select their group at
 * runtime and in completion but never appear in usage or help, which name only the canonical
 * group. A leaf's request names its command path as its `kind`; a new leaf also needs its
 * group's commands and services in `main.ts` and `composition.ts` when the group is new, and its
 * entry in the SDK of `sdk.ts`.
 */
export const puniParser = or(
  command('navigator', object({ group: constant('navigator'), request: navigatorParser }), {
    aliases: ['nav', 'n'],
    brief: message`Plan: decide what to do.`,
  }),
  command('dash', object({ group: constant('dash'), request: dashParser }), {
    aliases: ['d'],
    brief: message`Execute and operate: do it.`,
  }),
  command('burokrat', object({ group: constant('burokrat'), request: burokratParser }), {
    aliases: ['bur', 'b'],
    brief: message`Judge: decide whether it was done right.`,
  }),
  command('workflow', object({ group: constant('workflow'), request: workflowParser }), {
    aliases: ['w'],
    brief: message`Run workflows: tasks across the roles, paused for agents.`,
  }),
);

/** A parsed `puni` command line, discriminated by its canonical `group`. */
export type PuniCommand = InferValue<typeof puniParser>;

/** A canonical group name. */
export type Group = PuniCommand['group'];

/** The `puni` program: its parser, name and version. */
export const puniProgram: CliProgram<PuniCommand> = {
  parser: puniParser,
  name: 'puni',
  version: cliPackage.version,
};

type GroupRequest<Name extends Group> = Extract<PuniCommand, { group: Name }>['request'];

/**
 * A parsed command reduced to the one thing to do: print a help page, or run one leaf, whose
 * request's `kind` is its command path.
 */
export type Leaf = HelpRequest | Exclude<GroupRequest<Group>, HelpRequest>;

/**
 * The leaf a command line names, or the help of the bare group or sub-group it names, by its
 * full path.
 */
export function selectLeaf(command: PuniCommand): Leaf {
  const { request } = command;
  return request.kind === 'help'
    ? { kind: 'help', path: [command.group, ...request.path] }
    : request;
}
