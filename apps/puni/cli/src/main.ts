import {
  settingsExplanationText,
  type PuniSettingsExplanation,
  type createSettingsMigration,
  type PuniSettingsMigrationInput,
} from '@puni-monorepo/shared-planning';
import { hostname, userInfo } from 'node:os';
import {
  type PuniCommandExitCode,
  type PuniCommandBindingTable,
  type PuniCommandIo,
  exitCodeOf,
  type PuniFailureExitCodes,
  printHelp,
  readInvocation,
  runCliCommand,
  PuniUsageRefused,
  puniExitCodes,
} from '@puni-monorepo/shared-command';
import {
  explainDefect,
  PuniCheckoutMissing,
  PuniRegistryMissing,
} from '@puni-monorepo/shared-checkout';
import { PuniWbsSyncFailed } from '@puni-monorepo/shared-workflow';
import {
  type PuniServiceCallActor,
  callService,
  type PuniServiceCallEnv,
  type PuniServiceHost,
  type PuniServiceTable,
  PuniToolUnstarted,
} from '@puni-monorepo/shared-service';
import { planCommandBindings, type PuniPlanCommandSignatures } from '@puni-monorepo/navigator-plan';
import {
  researchCommandBindings,
  type PuniResearchCommandSignatures,
} from '@puni-monorepo/navigator-research';
import { ideaCommandBindings, type PuniIdeaCommandSignatures } from '@puni-monorepo/navigator-idea';
import { opsCommandBindings, type PuniOpsCommandSignatures } from '@puni-monorepo/dash-ops';
import { dashRunCommandBindings, type PuniDashRunCommandSignatures } from '@puni-monorepo/dash-run';
import {
  resourcesCommandBindings,
  type PuniResourcesCommandSignatures,
} from '@puni-monorepo/dash-resources';
import { dashCiCommandBindings, type PuniDashCiCommandSignatures } from '@puni-monorepo/dash-ci';
import {
  dashAuthCommandBindings,
  type PuniDashAuthCommandSignatures,
} from '@puni-monorepo/dash-auth';
import { uiCommandBindings, type PuniUiCommandSignatures } from '@puni-monorepo/dash-ui';
import {
  checkCommandBindings,
  type PuniCheckCommandSignatures,
} from '@puni-monorepo/burokrat-check';
import { wikiCommandBindings, type PuniWikiCommandSignatures } from '@puni-monorepo/burokrat-wiki';
import { repoCommandBindings, type PuniRepoCommandSignatures } from '@puni-monorepo/burokrat-repo';
import {
  recordCommandBindings,
  type PuniRecordCommandSignatures,
} from '@puni-monorepo/burokrat-record';
import { adrCommandBindings, type PuniAdrCommandSignatures } from '@puni-monorepo/burokrat-adr';
import {
  assessCommandBindings,
  type PuniAssessCommandSignatures,
} from '@puni-monorepo/burokrat-assess';
import {
  reviewCommandBindings,
  type PuniReviewCommandSignatures,
} from '@puni-monorepo/burokrat-review';
import {
  skillsCommandBindings,
  type PuniSkillsCommandSignatures,
} from '@puni-monorepo/burokrat-skills';
import {
  workflowGroupCommandBindings,
  type PuniWorkflowGroupCommandSignatures,
} from '@puni-monorepo/workflow-run';
import { createPuniContainer, puniHostOf } from './composition';
import {
  type PuniCommandAction,
  type PuniSettingsRequest,
  type PuniMigrationRequest,
  puniProgram,
  selectCommandAction,
} from './root-parser';
import { PuniActorKindUnknown, PuniCommandCloseFailed } from './failures';
import { causeList, describeCause } from '@puni-monorepo/shared-failures';

/**
 * The one place a failure is given an exit code of its own, by its tag; a command it ends exits
 * with that code. Every other recognized failure exits `failed`.
 */
export const failureExitCodes: PuniFailureExitCodes = {
  [PuniRegistryMissing.tag]: 'notARepository',
  [PuniCheckoutMissing.tag]: 'checkoutMissing',
  [PuniToolUnstarted.tag]: 'toolUnusable',
  [PuniWbsSyncFailed.tag]: 'remoteFailed',
};

interface PuniSettingsSignatures {
  readonly 'navigator settings migrate': {
    request: PuniMigrationRequest;
    input: PuniSettingsMigrationInput;
    output: ReturnType<ReturnType<typeof createSettingsMigration>>;
  };
  readonly 'navigator settings explain': {
    request: PuniSettingsRequest;
    input: Omit<PuniSettingsRequest, 'kind' | 'json'>;
    output: PuniSettingsExplanation;
  };
}

const settingsBindings: PuniCommandBindingTable<PuniSettingsSignatures> = {
  'navigator settings migrate': {
    input: ({ isApplying, commit, digest }) => ({ isApplying, commit, digest }),
    print(output, io) {
      io.stdout(JSON.stringify(output) + '\n');
      return puniExitCodes.done.code;
    },
  },
  'navigator settings explain': {
    input: ({ target, ref, size, strictness, preset, set, compare, scenario, history }) => ({
      target,
      ref,
      size,
      strictness,
      preset,
      set,
      compare,
      scenario,
      history,
    }),
    print(output, io, { json }) {
      io.stdout(json ? JSON.stringify(output) + '\n' : settingsExplanationText(output));
      return puniExitCodes.done.code;
    },
  },
};

/** Ties each CLI request to its service input and output, including settings explanations
 * rendered as text or JSON and checked migration reports rendered as JSON.
 */
export type PuniAllCommandSignatures = PuniSettingsSignatures &
  PuniPlanCommandSignatures &
  PuniResearchCommandSignatures &
  PuniIdeaCommandSignatures &
  PuniOpsCommandSignatures &
  PuniDashRunCommandSignatures &
  PuniResourcesCommandSignatures &
  PuniDashCiCommandSignatures &
  PuniDashAuthCommandSignatures &
  PuniUiCommandSignatures &
  PuniCheckCommandSignatures &
  PuniWikiCommandSignatures &
  PuniRepoCommandSignatures &
  PuniAdrCommandSignatures &
  PuniRecordCommandSignatures &
  PuniAssessCommandSignatures &
  PuniReviewCommandSignatures &
  PuniSkillsCommandSignatures &
  PuniWorkflowGroupCommandSignatures;

type PuniCommandPath = keyof PuniAllCommandSignatures;

export const puniCommandBindings: PuniCommandBindingTable<PuniAllCommandSignatures> = {
  ...settingsBindings,
  ...planCommandBindings,
  ...researchCommandBindings,
  ...ideaCommandBindings,
  ...opsCommandBindings,
  ...dashRunCommandBindings,
  ...resourcesCommandBindings,
  ...dashCiCommandBindings,
  ...dashAuthCommandBindings,
  ...uiCommandBindings,
  ...checkCommandBindings,
  ...wikiCommandBindings,
  ...repoCommandBindings,
  ...adrCommandBindings,
  ...recordCommandBindings,
  ...assessCommandBindings,
  ...reviewCommandBindings,
  ...skillsCommandBindings,
  ...workflowGroupCommandBindings,
};

export type PuniCliServiceHost = PuniServiceHost<{
  readonly puniServices: PuniServiceTable<PuniAllCommandSignatures>;
}>;

export type PuniCliEnv = Omit<PuniServiceCallEnv, 'workspace'>;

const actorKinds: readonly PuniServiceCallActor['kind'][] = ['person', 'agent', 'worker'];

/** A shell cannot tell a person from an agent, so the default is the least power: an agent. */
function actorKind(): PuniServiceCallActor['kind'] {
  const named = process.env['PUNI_ACTOR_KIND'];
  if (named === undefined) return 'agent';
  const kind = actorKinds.find((known) => known === named);
  if (kind === undefined) {
    throw new PuniActorKindUnknown({
      details: {
        named,
        known: `${actorKinds.slice(0, -1).join(', ')} or ${actorKinds.at(-1) ?? ''}`,
      },
    });
  }
  return kind;
}

/** @throws Error when `PUNI_ACTOR_KIND` names no kind of actor. */
export function localCliEnv(): PuniCliEnv {
  const named = {
    machine: process.env['PUNI_HOST_ID'] ?? hostname(),
    user: process.env['PUNI_ACTOR'] ?? userInfo().username,
    harness: process.env['PUNI_HARNESS'],
    model: process.env['PUNI_MODEL'],
    effort: process.env['PUNI_EFFORT'],
  };
  const labels = Object.fromEntries(
    Object.entries(named).flatMap(([key, value]) => (value === undefined ? [] : [[key, value]])),
  );
  return {
    host: { id: process.env['PUNI_HOST_ID'] ?? 'local', platform: process.platform, labels },
    actor: { kind: actorKind(), id: named.user },
    secrets:
      process.env['PUNI_WBS_API_KEY'] === undefined
        ? {}
        : { wbs: { provider: 'env', path: 'PUNI_WBS_API_KEY' } },
  };
}

function runPuniCommand<Path extends PuniCommandPath>(
  host: PuniCliServiceHost,
  env: PuniServiceCallEnv,
  path: Path,
  request: PuniAllCommandSignatures[Path]['request'],
  io: PuniCommandIo,
): Promise<PuniCommandExitCode> {
  return runCliCommand(
    puniCommandBindings[path],
    (input) => callService(host, (call) => call.resolve('puniServices')[path], { input, env }),
    request,
    io,
    explainDefect,
    (cause) => exitCodeOf(cause, failureExitCodes),
  );
}

/** Recorded in place of the arguments, which may hold anything. */
export type PuniCommandSelection = PuniCommandAction['kind'] | 'printed' | 'refused';

/** Exits with a code of `puniExitCodes`: `done`, `failed` on a failed judgement or a defect, `refused` on a refused line. */
export async function runPuni(
  args: readonly string[],
  io: PuniCommandIo,
  host: PuniCliServiceHost,
  select: (selection: PuniCommandSelection) => void = () => undefined,
  cliEnv: PuniCliEnv = localCliEnv(),
): Promise<PuniCommandExitCode> {
  let invocation;
  try {
    invocation = readInvocation(
      puniProgram,
      args,
      (text) => {
        io.stdout(text);
      },
      io.helpDisplay,
    );
  } catch (caught) {
    if (!(caught instanceof PuniUsageRefused)) throw caught;
    select('refused');
    io.stderr(`error: ${describeCause(caught)}\n`);
    return puniExitCodes.refused.code;
  }
  if (invocation.kind === 'printed') {
    select('printed');
    return puniExitCodes.done.code;
  }
  const action = selectCommandAction(invocation.command);
  select(action.kind);
  if (action.kind === 'help') {
    try {
      printHelp(
        puniProgram,
        action.path,
        (text) => {
          io.stdout(text);
        },
        io.helpDisplay,
        invocation.helpFormat,
      );
    } catch (caught) {
      if (!(caught instanceof PuniUsageRefused)) throw caught;
      io.stderr(`error: ${describeCause(caught)}\n`);
      return puniExitCodes.refused.code;
    }
    return puniExitCodes.done.code;
  }
  return runPuniCommand(host, { ...cliEnv, workspace: { root: io.cwd } }, action.kind, action, io);
}

function openPuniProcess() {
  const container = createPuniContainer();
  return { host: puniHostOf(container), close: () => container.close() };
}

/** Optique hands over help pages with their final newline but the version without one. */
function writeLine(text: string): void {
  process.stdout.write(text.endsWith('\n') ? text : `${text}\n`);
}

/** If the command and the close both throw, throws `PuniCommandCloseFailed`, the command's failure first. */
export async function runProcess(
  select: (selection: PuniCommandSelection) => void,
  puni: { readonly host: PuniCliServiceHost; close(): Promise<void> } = openPuniProcess(),
): Promise<void> {
  let failure: { readonly caught: unknown } | undefined;
  try {
    process.exitCode = await runPuni(
      process.argv.slice(2),
      {
        cwd: process.cwd(),
        helpDisplay: {
          isTty: process.stdout.isTTY,
          ...(process.stdout.columns > 0 ? { columns: process.stdout.columns } : {}),
          env: process.env,
        },
        stdout: writeLine,
        stderr: (text) => {
          process.stderr.write(text);
        },
      },
      puni.host,
      select,
    );
  } catch (caught) {
    failure = { caught };
  }
  try {
    await puni.close();
  } catch (closing) {
    if (failure === undefined) throw closing;
    throw new PuniCommandCloseFailed({ cause: causeList([failure.caught, closing]) });
  }
  if (failure !== undefined) throw failure.caught;
}
