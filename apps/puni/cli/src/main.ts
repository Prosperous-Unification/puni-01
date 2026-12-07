import { hostname, userInfo } from 'node:os';
import {
  type PuniCommandExitCode,
  type PuniCommandBindingTable,
  type PuniCommandIo,
  printHelp,
  readInvocation,
  runCliCommand,
  PuniUsageRefused,
} from '@puni-monorepo/shared-command';
import { explainDefect } from '@puni-monorepo/shared-checkout';
import {
  type PuniServiceCallActor,
  callService,
  type PuniServiceCallEnv,
  type PuniServiceHost,
  type PuniServiceTable,
} from '@puni-monorepo/shared-service';
import { planCommandBindings, type PuniPlanCommandSignatures } from '@puni-monorepo/navigator-plan';
import {
  researchCommandBindings,
  type PuniResearchCommandSignatures,
} from '@puni-monorepo/navigator-research';
import { opsCommandBindings, type PuniOpsCommandSignatures } from '@puni-monorepo/dash-ops';
import { dashRunCommandBindings, type PuniDashRunCommandSignatures } from '@puni-monorepo/dash-run';
import {
  resourcesCommandBindings,
  type PuniResourcesCommandSignatures,
} from '@puni-monorepo/dash-resources';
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
import { type PuniCommandAction, puniProgram, selectCommandAction } from './root-parser';

/** The signature of every `puni` command, by command path: each group's, which meet only here. */
export type PuniAllCommandSignatures = PuniPlanCommandSignatures &
  PuniResearchCommandSignatures &
  PuniOpsCommandSignatures &
  PuniDashRunCommandSignatures &
  PuniResourcesCommandSignatures &
  PuniCheckCommandSignatures &
  PuniWikiCommandSignatures &
  PuniRepoCommandSignatures &
  PuniAdrCommandSignatures &
  PuniRecordCommandSignatures &
  PuniAssessCommandSignatures &
  PuniReviewCommandSignatures &
  PuniSkillsCommandSignatures &
  PuniWorkflowGroupCommandSignatures;

/** A command's path. */
export type PuniCommandPath = keyof PuniAllCommandSignatures;

/** The command bindings of every command, by command path. */
export const puniCommandBindings: PuniCommandBindingTable<PuniAllCommandSignatures> = {
  ...planCommandBindings,
  ...researchCommandBindings,
  ...opsCommandBindings,
  ...dashRunCommandBindings,
  ...resourcesCommandBindings,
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

/** What `runPuni` needs of a call's container: the services of every command, by command path. */
export interface PuniCommandContainer {
  resolve(key: 'puniServices'): PuniServiceTable<PuniAllCommandSignatures>;
}

/** One call's container, which its opener closes once the command it runs has run. */
export interface PuniCliCallContainer extends PuniCommandContainer {
  close(): Promise<void>;
}

/** Where `runPuni` runs a command: a way to open a call holding an env, and the host's clock. */
export type PuniCliServiceHost = PuniServiceHost<{
  readonly puniServices: PuniServiceTable<PuniAllCommandSignatures>;
}>;

/** The env of a command line run here, but for its workspace root: the working directory. */
export type PuniCliEnv = Omit<PuniServiceCallEnv, 'workspace'>;

/** The kinds of actor `PUNI_ACTOR_KIND` may name. */
const actorKinds: readonly PuniServiceCallActor['kind'][] = ['person', 'agent', 'worker'];

/**
 * The kind of the actor calling the command line: as `PUNI_ACTOR_KIND` names it, else an agent.
 * The command line cannot tell that a person is at it: a terminal, a user name or the absence of
 * `PUNI_HARNESS` is as true for an agent's shell. So where nothing says, the caller has the least
 * power, an agent's, and a person says `PUNI_ACTOR_KIND=person` to answer a person's task.
 */
function actorKind(): PuniServiceCallActor['kind'] {
  const named = process.env['PUNI_ACTOR_KIND'];
  if (named === undefined) return 'agent';
  const kind = actorKinds.find((known) => known === named);
  if (kind === undefined) {
    throw new Error(
      `PUNI_ACTOR_KIND is ${named}; it names the caller as ${actorKinds.slice(0, -1).join(', ')} or ${actorKinds.at(-1) ?? ''}`,
    );
  }
  return kind;
}

/**
 * The env of a command line on this machine. The host is named `local` unless `PUNI_HOST_ID` names
 * it, and the actor by `PUNI_ACTOR` or else by the user's own name. The actor is of the kind
 * `PUNI_ACTOR_KIND` names (person, agent or worker), and an agent without it. The labels of the host say who a plan is filed by: the
 * machine and its user, by those variables or else by their own names, and the agent, as
 * `PUNI_HARNESS`, `PUNI_MODEL` and `PUNI_EFFORT` name it. It declares one secret, by reference only: the WBS API key `wbs`, as
 * the variable `PUNI_WBS_API_KEY`, when that variable is set.
 *
 * @throws Error when `PUNI_ACTOR_KIND` names no kind of actor.
 */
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

/**
 * Runs the command at `path` with `request`: its command turns the request into its service's
 * input, {@link callService} runs the service in a call of its own, and the command prints what
 * it answers, as {@link runCliCommand} says.
 */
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
  );
}

/**
 * What a command line selected, as a failure report records it in place of the arguments, which
 * may hold anything: a command's kind, `help`, `printed` for help, version or completion Optique
 * printed, or `refused`.
 */
export type PuniCommandSelection = PuniCommandAction['kind'] | 'printed' | 'refused';

/**
 * Runs one `puni` command line and answers with its exit code. A command runs in its own call,
 * which `host` opens with the env of `cliEnv` rooted at `io.cwd` and closes once it has run. The exit code is 0 on success, 1
 * when a judgement failed or the repository's inputs are defective, 2 when the command line is
 * refused or names something the repository does not have; a pass-through command returns its
 * remote command's own exit code once it started it. A bare group or sub-group prints its own
 * help. `select` hears what the line selected before anything runs. Anything unexpected
 * propagates.
 */
export async function runPuni(
  args: readonly string[],
  io: PuniCommandIo,
  host: PuniCliServiceHost,
  select: (selection: PuniCommandSelection) => void = () => undefined,
  cliEnv: PuniCliEnv = localCliEnv(),
): Promise<PuniCommandExitCode> {
  let invocation;
  try {
    invocation = readInvocation(puniProgram, args, (text) => {
      io.stdout(text);
    });
  } catch (caught) {
    if (!(caught instanceof PuniUsageRefused)) throw caught;
    select('refused');
    io.stderr(`error: ${caught.message}\n`);
    return 2;
  }
  if (invocation.kind === 'printed') {
    select('printed');
    return 0;
  }
  const action = selectCommandAction(invocation.command);
  select(action.kind);
  if (action.kind === 'help') {
    printHelp(puniProgram, action.path, (text) => {
      io.stdout(text);
    });
    return 0;
  }
  return runPuniCommand(host, { ...cliEnv, workspace: { root: io.cwd } }, action.kind, action, io);
}

/** The real graph of this process, as the host its commands run in, and a way to close it. */
function openPuniProcess() {
  const container = createPuniContainer();
  return { host: puniHostOf(container), close: () => container.close() };
}

/** Optique hands over help pages with their final newline but the version without one. */
function writeLine(text: string): void {
  process.stdout.write(text.endsWith('\n') ? text : `${text}\n`);
}

/**
 * Runs `puni` for this process: its arguments, working directory and streams, in calls `puni`
 * opens, telling `select` what the line selected. Sets `process.exitCode`, never exits, and
 * closes `puni` before it returns or rethrows. When the command throws and closing
 * then fails too, it throws an `AggregateError` of the command's failure, then the close
 * failure; a close failure alone is thrown as it is.
 */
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
    throw new AggregateError(
      [failure.caught, closing],
      'the command failed, then closing its services failed',
      { cause: closing },
    );
  }
  if (failure !== undefined) throw failure.caught;
}
