import type {
  PuniAmbientEnvironment,
  PuniAttachedSessions,
  PuniFileSystem,
  PuniProcessRunner,
  PuniTimers,
} from '@puni-monorepo/shared-ports';
import type { PuniK9sSessionResource } from '../contract';
import { createLocalPorts } from '../forward/local-ports.resource';

export interface PuniK9sSessionRequirements {
  readonly attachedSessions: PuniAttachedSessions;
  readonly timers: PuniTimers;
  readonly fileSystem: Pick<PuniFileSystem, 'exists' | 'readText'>;
  readonly ambientEnvironment: PuniAmbientEnvironment;
  readonly processRunner: Pick<PuniProcessRunner, 'runAwaited'>;
}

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
    runCaptured: (argv, { cwd, signal }) => processRunner.runAwaited(argv, { cwd, signal }),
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
