import type {
  PuniAmbientEnvironment,
  PuniAttachedSessions,
  PuniFileSystem,
  PuniProcessRunner,
  PuniTimers,
} from '@puni-monorepo/shared-ports';
import type { PuniK9sSessionResource } from '../contract';
import { describeCause } from '@puni-monorepo/shared-failures';
import { createLocalPorts } from '../forward/local-ports.resource';

export interface PuniK9sSessionRequirements {
  readonly attachedSessions: PuniAttachedSessions;
  readonly timers: PuniTimers;
  readonly fileSystem: Pick<PuniFileSystem, 'exists' | 'readText'>;
  readonly ambientEnvironment: PuniAmbientEnvironment;
  readonly processRunner: Pick<PuniProcessRunner, 'runAwaited'>;
}

/**
 * Replaces the shell with `$2...`, its stdout and stderr in the file `$1`: the process awaited is the
 * launcher itself, so `signal` still stops it, and no descendant inherits a captured pipe. A failure
 * to create the file is the shell's own message on the captured stderr, so its cause is kept.
 */
const execWithOutputIn = 'f=$1; shift; exec "$@" >"$f" 2>&1';

/**
 * The host a k9s session runs on, reached only through ports: the attached sessions for the child,
 * the signal guard, `which`, the private files and the terminal; the timers for every wait.
 */
export function createK9sSession({
  attachedSessions,
  timers,
  fileSystem,
  ambientEnvironment,
  processRunner,
}: PuniK9sSessionRequirements): PuniK9sSessionResource {
  const localPorts = createLocalPorts({ fileSystem });
  return {
    guardSignals: () => attachedSessions.guardSignals(),
    which: (tool) => attachedSessions.which(tool),
    portUse: (port) => localPorts.portUse(port),
    freePort: () => localPorts.freePort(),
    makePrivateDirectory: () =>
      attachedSessions.makePrivateDirectory(
        attachedSessions.temporaryBase(ambientEnvironment.variables()),
      ),
    writePrivateFile(path, text) {
      attachedSessions.writePrivateFile(path, text);
    },
    removePrivateFile(path) {
      attachedSessions.removePrivateFile(path);
    },
    removeDirectory(path) {
      attachedSessions.removeDirectory(path);
    },
    async runCaptured(argv, { cwd, signal, outputFile }) {
      if (outputFile === undefined) return processRunner.runAwaited(argv, { cwd, signal });
      const outcome = await processRunner.runAwaited(
        ['sh', '-c', execWithOutputIn, 'sh', outputFile, ...argv],
        { cwd, signal },
      );
      if (!fileSystem.exists(outputFile)) return outcome;
      let written: string;
      try {
        written = fileSystem.readText(outputFile);
      } catch (cause) {
        written = `its output in ${outputFile} could not be read: ${describeCause(cause)}\n`;
      }
      try {
        attachedSessions.removePrivateFile(outputFile);
      } catch (cause) {
        written += `its output file ${outputFile} could not be removed: ${describeCause(cause)}\n`;
      }
      return outcome.kind === 'exited' ? { ...outcome, stderr: outcome.stderr + written } : outcome;
    },
    startAttached: (argv, { cwd }) => attachedSessions.startAttached(argv, { cwd }),
    writeStdout(text) {
      attachedSessions.writeStdout(text);
    },
    writeStderr(text) {
      attachedSessions.writeStderr(text);
    },
    sleep: (ms) =>
      new Promise<void>((resolve) => {
        timers.after(ms, resolve);
      }),
    deadlineAfter(ms) {
      const controller = new AbortController();
      const timer = timers.after(ms, () => {
        controller.abort();
      });
      return {
        signal: controller.signal,
        stop() {
          timer.stop();
        },
      };
    },
  };
}
