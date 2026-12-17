import { join } from 'node:path';
import {
  type PuniCheckoutFilesResource,
  explainDefect,
  type PuniRepositoryRegistryResource,
} from '@puni-monorepo/shared-checkout';
import type { PuniAttachedProcessExited } from '@puni-monorepo/shared-command';
import { corj, describeCause } from '@puni-monorepo/shared-failures';
import { defectCall, PuniToolUnstarted, refuseCall } from '@puni-monorepo/shared-service';
import type {
  PuniK9sChild,
  PuniK9sSessionResource,
  PuniK9sSessions,
  PuniK9sSignalGuard,
  PuniK9sStepOutcome,
  PuniNodeInventoryResource,
  PuniOpsK9sInput,
  PuniOpsNode,
  PuniTestVmsResource,
} from '../contract';
import { PuniK9sMasterKept, PuniK9sNodeUnchosen, PuniNodeUnknown, opsDefects } from '../failures';
import {
  controlCheckArguments,
  controlExitArguments,
  controlMasterArguments,
  controlQueryArguments,
  destinationOf,
  isPortTakenFailure,
  type PuniMasterState,
  masterStateOf,
} from '../forward/forward';
import { k3sServerRole, type PuniNodeType, quoteForPosixShell } from '../nodes';
import { readKubeconfigFailure, rewriteKubeconfig } from './kubeconfig';

/** The guarded signals by number: a session one of them ended exits 128 plus it. */
const signalNumbers: Readonly<Record<string, number>> = { SIGHUP: 1, SIGINT: 2, SIGTERM: 15 };

/** k3s serves its API on the node's loopback. */
const k3sApi = { remoteHost: '127.0.0.1', remotePort: 6443 } as const;

/** The type whose single node is chosen when no node holds the k3s server role alone. */
const clusterNodeType: PuniNodeType = 'plat';

/** How long a child stopped on a noted signal has between SIGTERM and SIGKILL. */
const stopGraceMs = 2_000;

/** A control call of the cleanup that runs longer is cut off and its answer read as unknown. */
const controlCallLimitMs = 3_000;

/** `ssh -O check` after `-O exit`, until the master is absent: a master closes in the background. */
const masterChecks = { count: 5, intervalMs: 400 } as const;

/** Holds the forward open until the person stops it; quoted word by word for the remote shell. */
const holdCommand = ['sh', '-c', "trap 'exit 0' INT HUP TERM; while :; do sleep 1; done"];

const installs: Readonly<Record<'ssh' | 'k9s', string>> = {
  ssh: 'install the OpenSSH client from the system package manager (openssh-client on Debian and Ubuntu)',
  k9s: 'install it as https://k9scli.io/topics/install/ says',
};

/** Why a session failed: refused, as a refusal of the plan names it, or a defect of a boundary. */
interface PuniK9sFailure {
  readonly kind: 'refused' | 'defective';
  readonly reason: string;
  readonly cause?: unknown;
}

/** What a session holds that cleanup must undo, in the order it took them. */
interface PuniK9sHeld {
  masterAttempted: boolean;
  kubeconfigAttempted: boolean;
  child: Extract<PuniK9sChild, { kind: 'started' }> | undefined;
  childEnded: boolean;
}

interface PuniK9sTarget {
  readonly node: PuniOpsNode;
  readonly destination: readonly string[];
}

function refused(reason: string, cause?: unknown): PuniK9sFailure {
  return { kind: 'refused', reason, cause };
}

function defective(reason: string, cause?: unknown): PuniK9sFailure {
  return { kind: 'defective', reason, cause };
}

function unstarted(tool: string, reason: string): PuniK9sFailure {
  const cause = new PuniToolUnstarted({ details: { tool, reason } });
  return defective(cause.message, cause);
}

function firstLineOf(text: string): string {
  return text.trim().split('\n')[0] ?? '';
}

function exitOf(exitCode: number | null): string {
  return exitCode === null ? 'was stopped by a signal' : `exited ${String(exitCode)}`;
}

/** Why the input is refused before anything runs: both forms of a choice the flags exclude. */
function conflictOf(input: PuniOpsK9sInput): string | undefined {
  if (input.node !== undefined && input.testVm !== undefined) {
    return `name the node either as NODE (${input.node}), from the records, or as --test-vm ${input.testVm}, from the test VMs, not both`;
  }
  if (input.readOnly && input.write) return '--read-only and --write cannot both be given';
  return undefined;
}

/**
 * Whether k9s runs `--readonly`: on a real node unless `--write`, on a test machine only with
 * `--read-only` (point f-3: a real cluster is read, a test cluster is worked on).
 */
function isReadOnly(node: PuniOpsNode, input: PuniOpsK9sInput): boolean {
  return node.test === true ? input.readOnly : !input.write;
}

/** The failures of one session, thrown as one call stop: the first's kind, every reason in order. */
function stopWith(failures: readonly PuniK9sFailure[]): never {
  const [first] = failures;
  const reason = failures.map((failure) => failure.reason).join('; then ');
  if (first?.kind === 'refused') return refuseCall(reason, first.cause);
  return defectCall(reason, first?.cause);
}

/**
 * `puni dash ops k9s`: k9s on this machine against a node's k3s cluster, through an SSH master
 * forwarding a free loopback port to the node's API and a kubeconfig made for it in a private
 * directory, or with `--kubeconfig-only` that kubeconfig's `export` line while the forward holds.
 *
 * Signals are guarded from the start: the first SIGINT, SIGTERM or SIGHUP aborts the step that
 * runs, or stops the child (SIGTERM, then SIGKILL after two seconds), and cleanup runs. Cleanup
 * runs on every path: the kubeconfig goes first, so it is never left behind; then `ssh -O exit`
 * and up to five `-O check`, each cut off after three seconds and then read as unknown. Only a
 * master confirmed absent lets the directory go; otherwise it is kept, holding only the control
 * socket, and the session fails naming the command that closes it (f-16, the owner's choice).
 *
 * The session exits 128 plus a noted signal's number, else k9s's exit code; a failure without a
 * signal is thrown, every one in order. The kubeconfig's text is never printed or logged.
 */
export function createK9sSessions({
  k9sSession: session,
  nodeInventory,
  testVms,
  checkoutRegistry,
  checkoutFiles,
}: {
  readonly k9sSession: PuniK9sSessionResource;
  readonly nodeInventory: PuniNodeInventoryResource;
  readonly testVms: PuniTestVmsResource;
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
  readonly checkoutFiles: PuniCheckoutFilesResource;
}): PuniK9sSessions {
  const chooseFromRecords = (cwd: string, name: string | undefined): PuniOpsNode => {
    const records = checkoutRegistry.resolve(checkoutRegistry.locate(cwd), 'system-records');
    const files = checkoutFiles.open(records.root, records.type);
    if (name !== undefined) return nodeInventory.find(files, name);
    const nodes = nodeInventory.list(files);
    const holders = nodes.filter((node) => node.roles.includes(k3sServerRole));
    const typed = nodes.filter((node) => node.type === clusterNodeType);
    const [chosen] = holders.length === 1 ? holders : typed.length === 1 ? typed : [];
    if (chosen !== undefined) return chosen;
    throw new PuniK9sNodeUnchosen({
      details: {
        role: k3sServerRole,
        holders: holders.map((node) => node.name),
        type: clusterNodeType,
        typed: typed.map((node) => node.name),
      },
    });
  };

  const targetOf = (input: PuniOpsK9sInput, cwd: string): PuniK9sTarget | PuniK9sFailure => {
    try {
      if (input.testVm === undefined) {
        const node = chooseFromRecords(cwd, input.node);
        return { node, destination: destinationOf(node) };
      }
      const directory = testVms.directory();
      const node = nodeInventory.findTestVm(directory, input.testVm);
      return { node, destination: destinationOf(node, directory) };
    } catch (caught) {
      if (caught instanceof PuniNodeUnknown || caught instanceof PuniK9sNodeUnchosen) {
        return refused(caught.message, caught);
      }
      const reason = explainDefect(caught, opsDefects);
      if (reason === undefined) throw caught;
      return defective(reason, caught);
    }
  };

  const missingToolOf = (input: PuniOpsK9sInput): PuniK9sFailure | undefined => {
    const tools = input.kubeconfigOnly ? (['ssh'] as const) : (['ssh', 'k9s'] as const);
    const missing = tools.find((tool) => session.which(tool) === undefined);
    if (missing === undefined) return undefined;
    return refused(`${missing} is not on PATH: ${installs[missing]}`);
  };

  const portOf = (input: PuniOpsK9sInput): number | PuniK9sFailure => {
    if (input.port !== undefined) {
      // `unknown` lets ssh's own bind decide, as ExitOnForwardFailure makes it fail loudly.
      if (session.portUse(input.port) !== 'in use') return input.port;
      return refused(`the local port ${String(input.port)} is in use; name another with --port`);
    }
    const free = session.freePort();
    if ('port' in free) return free.port;
    return refused(`no local port could be chosen: ${free.problem}; name one with --port`);
  };

  /** Runs every step up to the child's end; each failure goes to `failures` and ends the run. */
  const runConnected = async (
    { input, cwd, guard }: { input: PuniOpsK9sInput; cwd: string; guard: PuniK9sSignalGuard },
    { node, destination }: PuniK9sTarget,
    { directory, port }: { directory: string; port: number },
    held: PuniK9sHeld,
    failures: PuniK9sFailure[],
  ): Promise<number | undefined> => {
    const socket = join(directory, 'control');
    const kubeconfig = join(directory, 'kubeconfig');
    const noted = guard.whenNoted.then(() => 'noted' as const);
    const captured = async (argv: readonly string[], outputFile?: string) => {
      if (guard.noted() !== undefined) return 'noted';
      const controller = new AbortController();
      const first = await Promise.race([
        session.runCaptured(argv, { cwd, signal: controller.signal, outputFile }),
        noted,
      ]);
      if (first === 'noted') controller.abort();
      return first;
    };
    const ran = (outcome: PuniK9sStepOutcome | 'noted') => {
      if (outcome === 'noted') return undefined;
      if (outcome.kind === 'unstarted') {
        failures.push(unstarted('ssh', outcome.reason));
        return undefined;
      }
      return outcome;
    };

    held.masterAttempted = true;
    const forward = { localPort: port, ...k3sApi };
    const log = join(directory, 'master.log');
    const master = ran(await captured(controlMasterArguments(socket, destination, forward), log));
    if (master === undefined) return undefined;
    if (master.exitCode !== 0) {
      failures.push(
        isPortTakenFailure(master.stderr)
          ? refused(
              `the local port ${String(port)} was taken before ssh could listen on it; run again, or name a free one with --port`,
            )
          : refused(
              `ssh to ${node.name} ${exitOf(master.exitCode)}: ${firstLineOf(master.stderr) || 'with no message'}`,
            ),
      );
      return undefined;
    }
    const sudo = ran(
      await captured(controlQueryArguments(socket, destination, ['sudo', '-n', 'true'])),
    );
    if (sudo === undefined) return undefined;
    if (sudo.exitCode !== 0) {
      failures.push(
        refused(
          `sudo on ${node.name} ${exitOf(sudo.exitCode)} without a password (${firstLineOf(sudo.stderr) || 'no message'}), and the kubeconfig takes sudo to read; give the SSH user passwordless sudo on the node, which converge, asking for no password, needs too`,
        ),
      );
      return undefined;
    }
    const read = ran(
      await captured(
        controlQueryArguments(socket, destination, [
          'sudo',
          '-n',
          'cat',
          '/etc/rancher/k3s/k3s.yaml',
        ]),
      ),
    );
    if (read === undefined) return undefined;
    if (read.exitCode !== 0) {
      const { problem, fix } = readKubeconfigFailure(read.exitCode, read.stderr);
      failures.push(refused(`${node.name}: ${problem}${fix === undefined ? '' : `; ${fix}`}`));
      return undefined;
    }
    const rewritten = rewriteKubeconfig(read.stdout, { port, name: node.name });
    if ('problem' in rewritten) {
      failures.push(defective(`${node.name}: ${rewritten.problem}`));
      return undefined;
    }
    // Marked before the write, so a write that fails part way is still removed (f-29).
    held.kubeconfigAttempted = true;
    try {
      session.writePrivateFile(kubeconfig, rewritten.text);
    } catch (caught) {
      failures.push(defective(`writing ${kubeconfig} failed: ${describeCause(caught)}`, caught));
      return undefined;
    }

    if (guard.noted() !== undefined) return undefined;
    let argv: readonly string[];
    let program: string;
    if (input.kubeconfigOnly) {
      session.writeStdout(`export KUBECONFIG=${quoteForPosixShell(kubeconfig)}\n`);
      session.writeStderr(
        `the kubeconfig reaches ${node.name}'s k3s API through 127.0.0.1:${String(port)} until this ends; stop it with Ctrl-C\n`,
      );
      argv = [
        'ssh',
        '-S',
        socket,
        '-tt',
        ...destination,
        '--',
        ...holdCommand.map(quoteForPosixShell),
      ];
      program = 'ssh';
    } else {
      const readOnly = isReadOnly(node, input) ? ['--readonly'] : [];
      argv = ['k9s', '--kubeconfig', kubeconfig, ...readOnly];
      program = 'k9s';
    }
    const child = session.startAttached(argv, { cwd });
    if (child.kind === 'unstarted') {
      failures.push(unstarted(program, child.reason));
      return undefined;
    }
    held.child = child;
    const ended = await Promise.race([child.exited, noted]);
    if (ended === 'noted') return undefined;
    held.childEnded = true;
    return ended;
  };

  /** `-O exit`, then `-O check` until the master reads absent; a call cut off reads as unknown. */
  const closeMaster = async (
    cwd: string,
    socket: string,
    destination: readonly string[],
  ): Promise<PuniMasterState> => {
    const bounded = async (argv: readonly string[]): Promise<PuniMasterState> => {
      const deadline = session.deadlineAfter(controlCallLimitMs);
      try {
        const outcome = await session.runCaptured(argv, { cwd, signal: deadline.signal });
        return deadline.signal.aborted ? 'unknown' : masterStateOf(outcome);
      } finally {
        deadline.stop();
      }
    };
    await bounded(controlExitArguments(socket, destination));
    let state: PuniMasterState = 'unknown';
    for (let check = 0; check < masterChecks.count && state !== 'absent'; check += 1) {
      if (check > 0) await session.sleep(masterChecks.intervalMs);
      state = await bounded(controlCheckArguments(socket, destination));
    }
    return state;
  };

  /** Undoes what `held` says was taken; its own failures are added, never thrown. */
  const cleanUp = async (
    cwd: string,
    { node, destination }: PuniK9sTarget,
    directory: string,
    held: PuniK9sHeld,
    failures: PuniK9sFailure[],
  ): Promise<void> => {
    if (held.child !== undefined && !held.childEnded) await held.child.stop(stopGraceMs);
    const attempt = (work: () => void, what: string) => {
      try {
        work();
      } catch (caught) {
        failures.push(defective(`${what} failed: ${describeCause(caught)}`, caught));
      }
    };
    const kubeconfig = join(directory, 'kubeconfig');
    if (held.kubeconfigAttempted) {
      attempt(() => {
        session.removePrivateFile(kubeconfig);
      }, `removing the kubeconfig ${kubeconfig}, which holds the cluster's credentials,`);
    }
    const socket = join(directory, 'control');
    const state = held.masterAttempted ? await closeMaster(cwd, socket, destination) : 'absent';
    if (state === 'absent') {
      attempt(() => {
        session.removeDirectory(directory);
      }, `removing ${directory}`);
      return;
    }
    const close = controlExitArguments(socket, destination).map(quoteForPosixShell).join(' ');
    const kept = new PuniK9sMasterKept({ details: { node: node.name, state, directory, close } });
    failures.push(defective(kept.message, kept));
  };

  /** The node and local port, or why the session is refused before it creates anything. */
  const preflightOf = (
    input: PuniOpsK9sInput,
    cwd: string,
  ): { readonly target: PuniK9sTarget; readonly port: number } | PuniK9sFailure => {
    const conflict = conflictOf(input);
    if (conflict !== undefined) return refused(conflict);
    const target = targetOf(input, cwd);
    if ('kind' in target) return target;
    const missing = missingToolOf(input);
    if (missing !== undefined) return missing;
    const port = portOf(input);
    if (typeof port !== 'number') return port;
    return { target, port };
  };

  const openGuarded = async (
    input: PuniOpsK9sInput,
    cwd: string,
    guard: PuniK9sSignalGuard,
    failures: PuniK9sFailure[],
  ): Promise<number | undefined> => {
    const ready = preflightOf(input, cwd);
    if ('kind' in ready) {
      failures.push(ready);
      return undefined;
    }
    const { target, port } = ready;
    let directory: string;
    try {
      directory = session.makePrivateDirectory();
    } catch (caught) {
      const reason = `making the session's private directory failed: ${describeCause(caught)}`;
      failures.push(defective(reason, caught));
      return undefined;
    }
    const held: PuniK9sHeld = {
      masterAttempted: false,
      kubeconfigAttempted: false,
      child: undefined,
      childEnded: false,
    };
    try {
      return await runConnected({ input, cwd, guard }, target, { directory, port }, held, failures);
    } finally {
      await cleanUp(cwd, target, directory, held, failures);
    }
  };

  const open = async (input: PuniOpsK9sInput, cwd: string): Promise<PuniAttachedProcessExited> => {
    const guard = session.guardSignals();
    try {
      const failures: PuniK9sFailure[] = [];
      const exitCode = await openGuarded(input, cwd, guard, failures);
      const signal = guard.noted();
      if (signal !== undefined) {
        for (const failure of failures) {
          session.writeStderr(`error: ${corj.scrubText(failure.reason)}\n`);
        }
        return { kind: 'exited', exitCode: 128 + (signalNumbers[signal] ?? 0) };
      }
      if (failures.length > 0) return stopWith(failures);
      if (exitCode === undefined) return defectCall('the k9s session ended with no exit code');
      return { kind: 'exited', exitCode };
    } finally {
      guard.release();
    }
  };

  return {
    name: 'dash ops k9s',
    run: async ({ input, env }) => ({ output: await open(input, env.workspace.root) }),
  };
}
