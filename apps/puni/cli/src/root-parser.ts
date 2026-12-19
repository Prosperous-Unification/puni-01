import {
  argument,
  choice,
  option,
  string,
  withDefault,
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
import { checkParser, principlesParser, prioritiesParser } from '@puni-monorepo/burokrat-check';
import { recordParser } from '@puni-monorepo/burokrat-record';
import { repoParser } from '@puni-monorepo/burokrat-repo';
import { reviewParser } from '@puni-monorepo/burokrat-review';
import { strictnessLevels } from '@puni-monorepo/shared-planning';
import { skillsParser } from '@puni-monorepo/burokrat-skills';
import { wikiParser } from '@puni-monorepo/burokrat-wiki';
import { admissionParser } from '@puni-monorepo/dash-admission';
import { authParser } from '@puni-monorepo/dash-auth';
import { authorityParser } from '@puni-monorepo/dash-authority';
import { dashCiParser } from '@puni-monorepo/dash-ci';
import { mcpParser } from '@puni-monorepo/dash-mcp';
import { opsParser } from '@puni-monorepo/dash-ops';
import { poolParser } from '@puni-monorepo/dash-pool';
import { dashProgressParser } from '@puni-monorepo/dash-progress';
import { releaseParser } from '@puni-monorepo/dash-release';
import { resourcesParser } from '@puni-monorepo/dash-resources';
import { dashRunParser } from '@puni-monorepo/dash-run';
import { uiParser } from '@puni-monorepo/dash-ui';
import { planParser } from '@puni-monorepo/navigator-plan';
import { navigatorProgressParser } from '@puni-monorepo/navigator-progress';
import { researchParser } from '@puni-monorepo/navigator-research';
import { ideaParser } from '@puni-monorepo/navigator-idea';
import {
  describedCommand,
  type PuniCliProgram,
  type PuniHelpRequest,
} from '@puni-monorepo/shared-command';
import { workflowParser } from '@puni-monorepo/workflow-run';
import cliPackage from '../package.json' with { type: 'json' };

const settingsExplainParser = object({
  kind: constant('navigator settings explain'),
  target: argument(string({ metavar: 'PLAN-OR-BUILD' }), {
    description: message`plan, build or a committed nav/settings/<workflow>/<name>.json path.`,
  }),
  ref: withDefault(
    option('--ref', string(), {
      description: message`Records revision to inspect (local HEAD by default).`,
    }),
    'HEAD',
  ),
  size: withDefault(
    option('--size', choice(['small', 'normal', 'risky'] as const), {
      description: message`The plan size whose settings to resolve; risky shows the risk floor.`,
    }),
    'normal',
  ),
  preset: optional(
    option('--settings-preset', string(), {
      description: message`With plan or build, select default, quick or a committed preset path.`,
    }),
  ),
  strictness: optional(
    option('--strictness', choice(strictnessLevels), {
      description: message`Resolve an explicit light, standard or strict level for this explanation.`,
    }),
  ),
  set: optional(
    option('--settings-override', string(), {
      description: message`Workflow settings override as JSON.`,
    }),
  ),
  compare: option('--compare', {
    description: message`Compare all three explicit levels on the same preset.`,
  }),
  scenario: withDefault(
    option('--scenario', choice(['example', 'k9s'] as const), {
      description: message`Select the example or k9s workload used to model verification and review costs.`,
    }),
    'example',
  ),
  history: optional(
    option('--history', string(), {
      description: message`Comparable local observations as JSON with startedAttempts and optional minutesPerCall samples.`,
    }),
  ),
  json: option('--json', {
    description: message`Print the explanation as JSON instead of text.`,
  }),
});
const settingsMigrationParser = object({
  kind: constant('navigator settings migrate'),
  isApplying: option('--apply', { description: message`Retain the checked candidate checkout.` }),
  commit: optional(
    option('--commit', string(), { description: message`Records HEAD from preview.` }),
  ),
  digest: optional(
    option('--digest', string(), { description: message`Inventory digest from preview.` }),
  ),
});
/** A preview request or an apply request bound to the preview commit and digest. */
export type PuniMigrationRequest = InferValue<typeof settingsMigrationParser>;
const settingsParser = map(
  optional(
    or(
      describedCommand('migrate', settingsMigrationParser, {
        brief: message`Preview or apply the live preset migration.`,
        description: message`Projects the settings presets the records repository holds at HEAD into their current form in a temporary checkout, checks that each keeps its routing, and prints a JSON report with the records commit and a digest. With --apply and that commit and digest it keeps the checked checkout, whose HEAD is the candidate commit, for publication. A changed preset or records commit refuses the apply; make a new preview.`,
        examples: [
          {
            line: 'puni navigator settings migrate',
            says: 'Previews the migration and prints its commit, digest and changes.',
          },
          {
            line: 'puni navigator settings migrate --apply --commit 0123abcd --digest 4567ef89',
            says: 'Applies the preview of that commit and digest and keeps the candidate checkout.',
          },
        ],
      }),
      describedCommand('explain', settingsExplainParser, {
        brief: message`Explain effective plan or build settings and compare levels.`,
        description: message`Resolves the settings a plan or build would run with, from the records repository at --ref, for a plan size, preset, strictness level and override. Each setting is printed with its value, unit, default, source, effect and cost. It changes nothing; use it before choosing a preset or level.`,
        examples: [
          {
            line: 'puni navigator settings explain plan --size risky --strictness light',
            says: 'Shows the settings of a risky plan at the light level.',
          },
          {
            line: 'puni navigator settings explain build --compare',
            says: 'Compares the light, standard and strict build settings.',
          },
          {
            line: 'puni navigator settings explain nav/settings/plan/example.json --json',
            says: 'Prints, as JSON, the settings a committed plan preset gives.',
          },
        ],
      }),
    ),
  ),
  (parsed) => parsed ?? ({ kind: 'help', path: ['settings'] } satisfies PuniHelpRequest),
);
export type PuniSettingsRequest = InferValue<typeof settingsExplainParser>;

const groupHelp: PuniHelpRequest = { kind: 'help', path: [] };

export const navigatorParser = map(
  optional(
    or(
      command('plan', planParser, {
        brief: message`File plans and export them.`,
      }),
      command('settings', settingsParser, { brief: message`Inspect workflow settings.` }),
      command('research', researchParser, {
        brief: message`File research in the records repository.`,
      }),
      command('idea', ideaParser, {
        brief: message`File ideas kept for later in the records repository.`,
      }),
      describedCommand('progress', navigatorProgressParser, {
        brief: message`Admit progress receipts and turn them into WBS commands.`,
        description: message`This group holds no commands yet, so it only prints this page.`,
      }),
    ),
  ),
  (parsed) => parsed ?? groupHelp,
);

/** What a dash group that holds no command yet says of itself: run, it prints its own help. */
const noCommandsYet = message`It holds no command yet; run alone, it prints this page and exits 0.`;

export const dashParser = map(
  optional(
    or(
      command('ops', opsParser, {
        brief: message`Reach the nodes of the inventory, and converge them.`,
      }),
      command('run', dashRunParser, { brief: message`Record runs and their outcomes.` }),
      describedCommand('progress', dashProgressParser, {
        brief: message`Record operator progress as receipts.`,
        description: noCommandsYet,
      }),
      command('resources', resourcesParser, {
        brief: message`Manage disposable worktrees and the commands run in them.`,
      }),
      describedCommand('release', releaseParser, {
        brief: message`Plan and run releases of a product.`,
        description: noCommandsYet,
      }),
      command('ci', dashCiParser, {
        brief: message`Run what CI runs, on the cluster and on GitHub.`,
      }),
      describedCommand('admission', admissionParser, {
        brief: message`Submit candidates for admission and run their checks.`,
        description: noCommandsYet,
      }),
      describedCommand('authority', authorityParser, {
        brief: message`Create, inspect and repair the authority of a repository.`,
        description: noCommandsYet,
      }),
      describedCommand('mcp', mcpParser, {
        brief: message`Issue credentials for the WBS MCP server.`,
        description: noCommandsYet,
      }),
      command('auth', authParser, {
        brief: message`Get an agent token from auth by the device flow, and call a resource with it.`,
      }),
      describedCommand('pool', poolParser, {
        brief: message`Store the keys of agent pools.`,
        description: noCommandsYet,
      }),
      command('ui', uiParser, {
        brief: message`Add UI kit components, run browser tests and write the Design System.`,
      }),
    ),
  ),
  (parsed) => parsed ?? groupHelp,
);

/** `optional`, not `or` with an empty branch: Optique's help would hide the bare form. */
export const burokratParser = map(
  optional(
    or(
      describedCommand('check', checkParser, {
        brief: message`Judge the repository against its rules.`,
        description: message`Runs the repository rules over the checkout holding puni.json, or the repository --repo names, and prints each finding with the rule it breaks, then ok or fail. With --staged it judges only the staged files; with --commits each commit of a range. It exits 1 on any finding and says when a newer rules version is out.`,
        examples: [
          { line: 'puni burokrat check', says: 'Judges the whole repository.' },
          {
            line: 'puni burokrat check --staged',
            says: 'Judges the staged files before a commit.',
          },
          {
            line: 'puni burokrat check --commits origin/main..HEAD',
            says: 'Judges each commit of the branch before a push.',
          },
        ],
      }),
      describedCommand('principles', principlesParser, {
        brief: message`List each rule of AGENTS.md with the repository rules that back it.`,
        description: message`Prints each rule of AGENTS.md by id and title, the repository rules that back it, and the lint rules that back it. Use it to see which check guards a rule, or that none does.`,
        examples: [
          {
            line: 'puni burokrat principles',
            says: 'Lists the rules and the checks behind each.',
          },
        ],
      }),
      describedCommand('priorities', prioritiesParser, {
        brief: message`List the test priorities, how to run each, and the smoke tests.`,
        description: message`Prints how a test is tagged with its priority level, what each level covers with examples, the bun test line that runs it, and how the smoke tests are run and chosen. Use it to tag a new test or to run only the tests that matter most.`,
        examples: [
          {
            line: 'puni burokrat priorities',
            says: 'Lists the levels p10 to p30 and the smoke tests.',
          },
        ],
      }),
      command('wiki', wikiParser, {
        brief: message`Print the wiki map, and the terms of the glossary.`,
      }),
      command('repo', repoParser, {
        brief: message`Set up the repositories puni governs, and raise their rules pin.`,
      }),
      command('adr', adrParser, { brief: message`File architecture decision records.` }),
      command('record', recordParser, {
        brief: message`List what the records repository holds.`,
      }),
      describedCommand('change', changeParser, {
        brief: message`Archive finished changes.`,
        description: message`This group holds no commands yet, so it only prints this page.`,
      }),
      command('skills', skillsParser, { brief: message`Manage PUNI's repository skills.` }),
      command('review', reviewParser, {
        brief: message`Review evidence against criteria and file the scored findings.`,
      }),
      command('assess', assessParser, {
        brief: message`List assessment criteria maps and assess the cost of outcomes.`,
      }),
    ),
  ),
  (parsed) => parsed ?? groupHelp,
);

const puniParser = or(
  describedCommand(
    'navigator',
    object({ group: constant('navigator'), request: navigatorParser }),
    {
      aliases: ['nav', 'n'],
      brief: message`Plan: decide what to do.`,
      description: message`File plans, research and ideas in the records repository, export plans, and inspect the settings a plan or build runs with.`,
    },
  ),
  describedCommand('dash', object({ group: constant('dash'), request: dashParser }), {
    aliases: ['d'],
    brief: message`Execute and operate: do it.`,
    description: message`Reach and converge the nodes, run what CI runs, manage worktrees, releases and the UI kit, and record runs and progress.`,
  }),
  describedCommand('burokrat', object({ group: constant('burokrat'), request: burokratParser }), {
    aliases: ['bur', 'b'],
    brief: message`Judge: decide whether it was done right.`,
    description: message`Check the repository against its rules, list the rules and the wiki, keep records, and review work against criteria.`,
  }),
  describedCommand('workflow', object({ group: constant('workflow'), request: workflowParser }), {
    aliases: ['w'],
    brief: message`Run workflows: tasks across the roles, paused for agents.`,
    description: message`Start a run of a workflow, continue it, answer its tickets, and report on it.`,
  }),
);

export type PuniParsedCommandLine = InferValue<typeof puniParser>;

export type PuniRoleName = PuniParsedCommandLine['group'];

export const puniProgram: PuniCliProgram<PuniParsedCommandLine> = {
  parser: puniParser,
  name: 'puni',
  version: cliPackage.version,
  description: 'the PUNI platform: plan the work, do it, judge it, run it as workflows.',
  rootCommandNoun: 'role',
};

type GroupRequest<Name extends PuniRoleName> = Extract<
  PuniParsedCommandLine,
  { group: Name }
>['request'];

export type PuniCommandAction =
  PuniHelpRequest | Exclude<GroupRequest<PuniRoleName>, PuniHelpRequest>;

export function selectCommandAction(command: PuniParsedCommandLine): PuniCommandAction {
  const { request } = command;
  return request.kind === 'help'
    ? { kind: 'help', path: [command.group, ...request.path] }
    : request;
}
