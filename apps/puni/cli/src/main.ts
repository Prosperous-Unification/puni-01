import {
  type CommandExitCode,
  type Io,
  printHelp,
  readInvocation,
  UsageRefused,
} from '@puni-monorepo/shared-command';
import type { AdrExports } from '@puni-monorepo/burokrat-adr';
import type { AssessExports } from '@puni-monorepo/burokrat-assess';
import type { CheckExports } from '@puni-monorepo/burokrat-check';
import type { SkillsExports } from '@puni-monorepo/burokrat-skills';
import type { ReviewExports } from '@puni-monorepo/burokrat-review';
import type { RepoExports } from '@puni-monorepo/burokrat-repo';
import type { WikiExports } from '@puni-monorepo/burokrat-wiki';
import type { OpsExports } from '@puni-monorepo/dash-ops';
import type { ResourcesExports } from '@puni-monorepo/dash-resources';
import type { RunExports } from '@puni-monorepo/dash-run';
import type { PlanExports } from '@puni-monorepo/navigator-plan';
import type { ResearchExports } from '@puni-monorepo/navigator-research';
import type { WorkflowRunExports } from '@puni-monorepo/workflow-run';
import type { Env } from '@puni-monorepo/shared-service';
import { createPuniContainer, openPuniCall } from './composition';
import { handlerKeys, type Leaf, puniProgram, selectLeaf } from './root-parser';

/** Everything the groups export: their commands and their services, by key. */
export type CommandExports = PlanExports &
  ResearchExports &
  OpsExports &
  RunExports &
  ResourcesExports &
  CheckExports &
  WikiExports &
  RepoExports &
  AdrExports &
  AssessExports &
  ReviewExports &
  SkillsExports &
  WorkflowRunExports;

/** The key of a leaf's command service. */
type CommandKey = (typeof handlerKeys)[keyof typeof handlerKeys];

/** What `runPuni` needs of a container: the command services by their keys. */
export interface CommandContainer {
  resolve<Key extends CommandKey>(key: Key): CommandExports[Key];
}

/** One call's container, which its opener closes once the command it holds has run. */
export interface CallContainer extends CommandContainer {
  close(): Promise<void>;
}

/** Opens the container of one call, holding `env`: a child of the graph's container. */
export type OpenCall = (env: Env) => CallContainer;

/** The env of a command line run here, but for its workspace root: the working directory. */
export type CliEnv = Omit<Env, 'workspace'>;

/**
 * The env of a command line on this machine. The host and the actor are named `local` unless
 * `PUNI_HOST_ID` or `PUNI_ACTOR` names them, so nothing a call records carries this machine's
 * hostname or its user's name; it declares no secrets.
 */
export function localCliEnv(): CliEnv {
  return {
    host: { id: process.env['PUNI_HOST_ID'] ?? 'local', platform: process.platform, labels: {} },
    actor: { kind: 'person', id: process.env['PUNI_ACTOR'] ?? 'local' },
    secrets: {},
  };
}

/**
 * Runs `command` in a call opened by `openCall` and closes the call whether it answered or threw.
 * A command's failure propagates once the call is closed; when closing fails as well, both are
 * thrown as an `AggregateError`, the command's failure first.
 */
async function inCall(
  openCall: OpenCall,
  env: Env,
  command: (call: CallContainer) => CommandExitCode | Promise<CommandExitCode>,
): Promise<CommandExitCode> {
  const call = openCall(env);
  let code: CommandExitCode;
  try {
    code = await command(call);
  } catch (failure) {
    await call.close().catch((closing: unknown) => {
      throw new AggregateError(
        [failure, closing],
        'the command failed, then its call did not close',
        {
          cause: closing,
        },
      );
    });
    throw failure;
  }
  await call.close();
  return code;
}

/**
 * What a command line selected, as a failure report records it in place of the arguments, which
 * may hold anything: a leaf's kind, `help`, `printed` for help, version or completion Optique
 * printed, or `refused`.
 */
export type CommandSelection = Leaf['kind'] | 'printed' | 'refused';

/**
 * Runs one `puni` command line and answers with its exit code. A leaf runs in its own call: a
 * container `openCall` opens with the env of `cliEnv` rooted at `io.cwd`, closed once the leaf
 * has run. The exit code is 0 on success, 1
 * when a judgement failed or the repository's inputs are defective, 2 when the command line is
 * refused or names something the repository does not have; a pass-through command returns its
 * remote command's own exit code once it started it. A bare group or sub-group prints its own
 * help. `select` hears what the line selected before anything runs. Anything unexpected
 * propagates.
 */
export async function runPuni(
  args: readonly string[],
  io: Io,
  openCall: OpenCall,
  select: (selection: CommandSelection) => void = () => undefined,
  cliEnv: CliEnv = localCliEnv(),
): Promise<CommandExitCode> {
  let invocation;
  try {
    invocation = readInvocation(puniProgram, args, (text) => {
      io.stdout(text);
    });
  } catch (caught) {
    if (!(caught instanceof UsageRefused)) throw caught;
    select('refused');
    io.stderr(`error: ${caught.message}\n`);
    return 2;
  }
  if (invocation.kind === 'printed') {
    select('printed');
    return 0;
  }
  const leaf = selectLeaf(invocation.command);
  select(leaf.kind);
  const env: Env = { ...cliEnv, workspace: { root: io.cwd } };
  switch (leaf.kind) {
    case 'help':
      printHelp(puniProgram, leaf.path, (text) => {
        io.stdout(text);
      });
      return 0;
    case 'navigator plan add':
      return inCall(openCall, env, (call) =>
        call.resolve(handlerKeys[leaf.kind]).run(leaf.request, io),
      );
    case 'navigator research add':
      return inCall(openCall, env, (call) =>
        call.resolve(handlerKeys[leaf.kind]).run(leaf.request, io),
      );
    case 'dash ops ssh':
      return inCall(openCall, env, (call) =>
        call.resolve(handlerKeys[leaf.kind]).run(leaf.request, io),
      );
    case 'dash ops k3s':
      return inCall(openCall, env, (call) =>
        call.resolve(handlerKeys[leaf.kind]).run(leaf.request, io),
      );
    case 'dash run log':
      return inCall(openCall, env, (call) =>
        call.resolve(handlerKeys[leaf.kind]).run(leaf.request, io),
      );
    case 'dash resources create':
      return inCall(openCall, env, (call) =>
        call.resolve(handlerKeys[leaf.kind]).run(leaf.request, io),
      );
    case 'dash resources list':
      return inCall(openCall, env, (call) =>
        call.resolve(handlerKeys[leaf.kind]).run(leaf.request, io),
      );
    case 'dash resources exec':
      return inCall(openCall, env, (call) =>
        call.resolve(handlerKeys[leaf.kind]).run(leaf.request, io),
      );
    case 'dash resources remove':
      return inCall(openCall, env, (call) =>
        call.resolve(handlerKeys[leaf.kind]).run(leaf.request, io),
      );
    case 'burokrat check':
      return inCall(openCall, env, (call) =>
        call.resolve(handlerKeys[leaf.kind]).run(leaf.request, io),
      );
    case 'burokrat wiki map':
      return inCall(openCall, env, (call) =>
        call.resolve(handlerKeys[leaf.kind]).run(leaf.request, io),
      );
    case 'burokrat repo init':
      return inCall(openCall, env, (call) =>
        call.resolve(handlerKeys[leaf.kind]).run(leaf.request, io),
      );
    case 'burokrat repo upgrade':
      return inCall(openCall, env, (call) =>
        call.resolve(handlerKeys[leaf.kind]).run(leaf.request, io),
      );
    case 'burokrat adr add':
      return inCall(openCall, env, (call) =>
        call.resolve(handlerKeys[leaf.kind]).run(leaf.request, io),
      );
    case 'burokrat assess templates':
      return inCall(openCall, env, (call) =>
        call.resolve(handlerKeys[leaf.kind]).run(leaf.request, io),
      );
    case 'burokrat skills install':
      return inCall(openCall, env, (call) =>
        call.resolve(handlerKeys[leaf.kind]).run(leaf.request, io),
      );
    case 'burokrat review start':
      return inCall(openCall, env, (call) =>
        call.resolve(handlerKeys[leaf.kind]).run(leaf.request, io),
      );
    case 'burokrat review next':
      return inCall(openCall, env, (call) =>
        call.resolve(handlerKeys[leaf.kind]).run(leaf.request, io),
      );
    case 'burokrat review submit':
      return inCall(openCall, env, (call) =>
        call.resolve(handlerKeys[leaf.kind]).run(leaf.request, io),
      );
    case 'burokrat review file':
      return inCall(openCall, env, (call) =>
        call.resolve(handlerKeys[leaf.kind]).run(leaf.request, io),
      );
    case 'burokrat assess outcomes':
      return inCall(openCall, env, (call) =>
        call.resolve(handlerKeys[leaf.kind]).run(leaf.request, io),
      );
    case 'workflow list':
      return inCall(openCall, env, (call) =>
        call.resolve(handlerKeys[leaf.kind]).run(leaf.request, io),
      );
    case 'workflow run':
      return inCall(openCall, env, (call) =>
        call.resolve(handlerKeys[leaf.kind]).run(leaf.request, io),
      );
    case 'workflow next':
      return inCall(openCall, env, (call) =>
        call.resolve(handlerKeys[leaf.kind]).run(leaf.request, io),
      );
    case 'workflow submit':
      return inCall(openCall, env, (call) =>
        call.resolve(handlerKeys[leaf.kind]).run(leaf.request, io),
      );
  }
}

/** The real graph of this process, and a way to open one call in it. */
function openPuniProcess() {
  const container = createPuniContainer();
  return {
    openCall: (env: Env) => openPuniCall(container, env),
    close: () => container.close(),
  };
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
  select: (selection: CommandSelection) => void,
  puni: { readonly openCall: OpenCall; close(): Promise<void> } = openPuniProcess(),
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
      puni.openCall,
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
