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
      command('plan', planParser, { brief: message`File plans in the records repository.` }),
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
 * group. A new leaf also needs a `Leaf` member whose kind is its words after the program, an
 * entry in {@link handlerKeys}, a case in its group's `select…Leaf`, a case in `runPuni` in
 * `main.ts`, and its entry in the SDK of `sdk.ts`.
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
type BurokratRequest = GroupRequest<'burokrat'>;
type DashRequest = GroupRequest<'dash'>;
type NavigatorRequest = GroupRequest<'navigator'>;
type WorkflowRequest = GroupRequest<'workflow'>;

/** A parsed command reduced to the one thing to do: print a help page, or run one leaf. */
export type Leaf =
  | HelpRequest
  | {
      readonly kind: 'navigator plan add';
      readonly request: Extract<NavigatorRequest, { kind: 'plan add' }>;
    }
  | {
      readonly kind: 'navigator research add';
      readonly request: Extract<NavigatorRequest, { kind: 'research add' }>;
    }
  | {
      readonly kind: 'dash ops ssh';
      readonly request: Extract<DashRequest, { kind: 'ops ssh' }>;
    }
  | {
      readonly kind: 'dash ops k3s';
      readonly request: Extract<DashRequest, { kind: 'ops k3s' }>;
    }
  | {
      readonly kind: 'dash run log';
      readonly request: Extract<DashRequest, { kind: 'run log' }>;
    }
  | {
      readonly kind: 'dash resources create';
      readonly request: Extract<DashRequest, { kind: 'resources create' }>;
    }
  | {
      readonly kind: 'dash resources list';
      readonly request: Extract<DashRequest, { kind: 'resources list' }>;
    }
  | {
      readonly kind: 'dash resources exec';
      readonly request: Extract<DashRequest, { kind: 'resources exec' }>;
    }
  | {
      readonly kind: 'dash resources remove';
      readonly request: Extract<DashRequest, { kind: 'resources remove' }>;
    }
  | {
      readonly kind: 'burokrat check';
      readonly request: Extract<BurokratRequest, { kind: 'check' }>;
    }
  | {
      readonly kind: 'burokrat wiki map';
      readonly request: Extract<BurokratRequest, { kind: 'wiki map' }>;
    }
  | {
      readonly kind: 'burokrat repo init';
      readonly request: Extract<BurokratRequest, { kind: 'repo init' }>;
    }
  | {
      readonly kind: 'burokrat repo upgrade';
      readonly request: Extract<BurokratRequest, { kind: 'repo upgrade' }>;
    }
  | {
      readonly kind: 'burokrat adr add';
      readonly request: Extract<BurokratRequest, { kind: 'adr add' }>;
    }
  | {
      readonly kind: 'burokrat assess templates';
      readonly request: Extract<BurokratRequest, { kind: 'assess templates' }>;
    }
  | {
      readonly kind: 'burokrat skills install';
      readonly request: Extract<BurokratRequest, { kind: 'skills install' }>;
    }
  | {
      readonly kind: 'burokrat review start';
      readonly request: Extract<BurokratRequest, { kind: 'review start' }>;
    }
  | {
      readonly kind: 'burokrat review next';
      readonly request: Extract<BurokratRequest, { kind: 'review next' }>;
    }
  | {
      readonly kind: 'burokrat review submit';
      readonly request: Extract<BurokratRequest, { kind: 'review submit' }>;
    }
  | {
      readonly kind: 'burokrat review file';
      readonly request: Extract<BurokratRequest, { kind: 'review file' }>;
    }
  | {
      readonly kind: 'burokrat assess outcomes';
      readonly request: Extract<BurokratRequest, { kind: 'assess outcomes' }>;
    }
  | { readonly kind: 'workflow list'; readonly request: Extract<WorkflowRequest, { kind: 'list' }> }
  | { readonly kind: 'workflow run'; readonly request: Extract<WorkflowRequest, { kind: 'run' }> }
  | { readonly kind: 'workflow next'; readonly request: Extract<WorkflowRequest, { kind: 'next' }> }
  | {
      readonly kind: 'workflow submit';
      readonly request: Extract<WorkflowRequest, { kind: 'submit' }>;
    };

/** The container key of the command service that runs each leaf kind. */
export const handlerKeys = {
  'navigator plan add': 'navigatorPlanAddCommand',
  'navigator research add': 'navigatorResearchAddCommand',
  'dash ops ssh': 'dashOpsSshCommand',
  'dash ops k3s': 'dashOpsK3sCommand',
  'dash run log': 'dashRunLogCommand',
  'dash resources create': 'dashResourcesCreateCommand',
  'dash resources list': 'dashResourcesListCommand',
  'dash resources exec': 'dashResourcesExecCommand',
  'dash resources remove': 'dashResourcesRemoveCommand',
  'burokrat check': 'burokratCheckCommand',
  'burokrat wiki map': 'burokratWikiMapCommand',
  'burokrat repo init': 'burokratRepoInitCommand',
  'burokrat repo upgrade': 'burokratRepoUpgradeCommand',
  'burokrat adr add': 'burokratAdrAddCommand',
  'burokrat assess templates': 'burokratAssessTemplatesCommand',
  'burokrat skills install': 'burokratSkillsInstallCommand',
  'burokrat review start': 'burokratReviewStartCommand',
  'burokrat review next': 'burokratReviewNextCommand',
  'burokrat review submit': 'burokratReviewSubmitCommand',
  'burokrat review file': 'burokratReviewFileCommand',
  'burokrat assess outcomes': 'burokratAssessOutcomesCommand',
  'workflow list': 'workflowListCommand',
  'workflow run': 'workflowRunCommand',
  'workflow next': 'workflowNextCommand',
  'workflow submit': 'workflowSubmitCommand',
} as const satisfies Record<Exclude<Leaf['kind'], 'help'>, string>;

function selectNavigatorLeaf(request: NavigatorRequest): Leaf {
  switch (request.kind) {
    case 'help':
      return { kind: 'help', path: ['navigator', ...request.path] };
    case 'plan add':
      return { kind: 'navigator plan add', request };
    case 'research add':
      return { kind: 'navigator research add', request };
  }
}

function selectDashLeaf(request: DashRequest): Leaf {
  switch (request.kind) {
    case 'help':
      return { kind: 'help', path: ['dash', ...request.path] };
    case 'ops ssh':
      return { kind: 'dash ops ssh', request };
    case 'ops k3s':
      return { kind: 'dash ops k3s', request };
    case 'run log':
      return { kind: 'dash run log', request };
    case 'resources create':
      return { kind: 'dash resources create', request };
    case 'resources list':
      return { kind: 'dash resources list', request };
    case 'resources exec':
      return { kind: 'dash resources exec', request };
    case 'resources remove':
      return { kind: 'dash resources remove', request };
  }
}

function selectBurokratLeaf(request: BurokratRequest): Leaf {
  switch (request.kind) {
    case 'help':
      return { kind: 'help', path: ['burokrat', ...request.path] };
    case 'check':
      return { kind: 'burokrat check', request };
    case 'wiki map':
      return { kind: 'burokrat wiki map', request };
    case 'repo init':
      return { kind: 'burokrat repo init', request };
    case 'repo upgrade':
      return { kind: 'burokrat repo upgrade', request };
    case 'adr add':
      return { kind: 'burokrat adr add', request };
    case 'assess templates':
      return { kind: 'burokrat assess templates', request };
    case 'skills install':
      return { kind: 'burokrat skills install', request };
    case 'review start':
      return { kind: 'burokrat review start', request };
    case 'review next':
      return { kind: 'burokrat review next', request };
    case 'review submit':
      return { kind: 'burokrat review submit', request };
    case 'review file':
      return { kind: 'burokrat review file', request };
    case 'assess outcomes':
      return { kind: 'burokrat assess outcomes', request };
  }
}

function selectWorkflowLeaf(request: WorkflowRequest): Leaf {
  switch (request.kind) {
    case 'help':
      return { kind: 'help', path: ['workflow', ...request.path] };
    case 'list':
      return { kind: 'workflow list', request };
    case 'run':
      return { kind: 'workflow run', request };
    case 'next':
      return { kind: 'workflow next', request };
    case 'submit':
      return { kind: 'workflow submit', request };
  }
}

/** The leaf `command` names; a bare group or sub-group is the help of its full path. */
export function selectLeaf(command: PuniCommand): Leaf {
  switch (command.group) {
    case 'navigator':
      return selectNavigatorLeaf(command.request);
    case 'dash':
      return selectDashLeaf(command.request);
    case 'burokrat':
      return selectBurokratLeaf(command.request);
    case 'workflow':
      return selectWorkflowLeaf(command.request);
  }
}
