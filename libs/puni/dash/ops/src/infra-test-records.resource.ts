import { join } from 'node:path';
import { longTextCorj } from '@puni-monorepo/shared-failures';
import type {
  PuniAmbientEnvironment,
  PuniClock,
  PuniFileSystem,
  PuniProcessRunner,
  PuniTimers,
} from '@puni-monorepo/shared-ports';
import { mustRun } from './container-images.resource';
import type { PuniInfraTestRecordsResource } from './contract';
import { PuniInfraTestFileMissing } from './failures';
import { infraTestsDirectory, infraTestStampPath } from './infra-tests';
import { puniCacheDirectory } from './nodes';

/** What the test's records need: its timers pause a test while a VM's own timer runs. */
export interface PuniInfraTestRecordsRequirements {
  readonly processRunner: PuniProcessRunner;
  readonly fileSystem: PuniFileSystem;
  readonly ambientEnvironment: PuniAmbientEnvironment;
  readonly clock: PuniClock;
  readonly timers: PuniTimers;
}

/** The stamps, progress files and scripts' logs of `puni dash ops vm test`, in puni's cache. */
export function createInfraTestRecords({
  processRunner,
  fileSystem,
  ambientEnvironment,
  clock,
  timers,
}: PuniInfraTestRecordsRequirements): PuniInfraTestRecordsResource {
  const cache = () =>
    puniCacheDirectory(ambientEnvironment.variables(), fileSystem.homeDirectory());
  const directory = () => {
    const path = infraTestsDirectory(cache());
    fileSystem.makeDirectory(path);
    mustRun(processRunner, ['chmod', '0700', path]);
    return path;
  };
  // A write replaces the file by a rename, so its mode is set after; the file lies in a directory
  // only its owner enters, so it is never readable by another meanwhile.
  const writePrivate = (path: string, text: string) => {
    fileSystem.write(path, text);
    mustRun(processRunner, ['chmod', '0600', path]);
  };
  const stampOf = () => clock.now().toISOString().replaceAll(/[:.]/gu, '');
  return {
    stampPath: (type, scope) => infraTestStampPath(cache(), type, scope),
    stampText(type, scope) {
      const path = infraTestStampPath(cache(), type, scope);
      return fileSystem.exists(path) ? fileSystem.readText(path) : undefined;
    },
    writeStamp(stamp) {
      directory();
      const path = infraTestStampPath(cache(), stamp.type, stamp.scope);
      // eslint-disable-next-line puni/scrubbed-writes -- the test's own record: step names, results and the scrubbed reasons its steps give
      fileSystem.write(path, `${JSON.stringify(stamp, null, 2)}\n`);
      return path;
    },
    progress(type) {
      const path = join(directory(), `${type}.progress.log`);
      fileSystem.write(path, '');
      return {
        path,
        write: (line) => {
          fileSystem.append(path, longTextCorj.scrubText(`${clock.now().toISOString()} ${line}\n`));
        },
      };
    },
    async runScript(ansible, path, args, what) {
      const done = await processRunner.runAwaited(
        [path.endsWith('.ts') ? 'bun' : 'bash', join(ansible, path), ...args],
        {
          cwd: ansible,
        },
      );
      const logs = join(directory(), 'logs');
      fileSystem.makeDirectory(logs);
      const log = join(logs, `${stampOf()}-${what}.log`);
      const text = done.kind === 'unstarted' ? done.reason : `${done.stdout}\n${done.stderr}`;
      fileSystem.write(log, longTextCorj.scrubText(text));
      return {
        exitCode: done.kind === 'exited' ? done.exitCode : null,
        // Scrubbed whole before its last line is taken: a value's label may be on the line before.
        lastLine:
          longTextCorj
            .scrubText(done.kind === 'exited' ? done.stdout : done.reason)
            .trim()
            .split('\n')
            .at(-1) ?? '',
        log,
      };
    },
    readAnsibleFile(ansible, path) {
      const file = join(ansible, path);
      if (!fileSystem.exists(file)) throw new PuniInfraTestFileMissing({ details: { path: file } });
      return fileSystem.readText(file);
    },
    writePrivate,
    now: () => clock.now(),
    pause: (seconds) =>
      new Promise((resolve) => {
        timers.after(seconds * 1000, resolve);
      }),
  };
}
