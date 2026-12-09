import { join } from 'node:path';
import type { PuniFileSystem, PuniProcessRunner } from '@puni-monorepo/shared-ports';
import { sha256 } from '@puni-monorepo/shared-workflow';
import {
  PuniContainerImageFailed,
  PuniOpsCommandFailed,
  PuniOpsCommandUnstarted,
} from './failures';

export interface PuniContainerImageRequirements {
  readonly processRunner: PuniProcessRunner;
  readonly fileSystem: PuniFileSystem;
}

export function mustRun(
  processRunner: PuniProcessRunner,
  argv: readonly string[],
  cwd = '/',
): string {
  const done = processRunner.run(argv, { cwd });
  if (done.kind === 'unstarted') {
    throw new PuniOpsCommandUnstarted({ details: { command: argv[0] ?? '', reason: done.reason } });
  }
  if (done.exitCode !== 0) {
    const said = `${done.stderr}${done.stdout}`.trim().split('\n').slice(-5).join('\n');
    throw new PuniOpsCommandFailed({
      details: { command: argv.slice(0, 3).join(' '), exitCode: done.exitCode, said },
    });
  }
  return done.stdout;
}

/** Tagged by a hash of every file in `directory`: a change builds anew, else it is reused. */
export function ensureImage(
  { processRunner, fileSystem }: PuniContainerImageRequirements,
  name: string,
  directory: string,
): string {
  if (!fileSystem.exists(join(directory, 'Containerfile'))) {
    throw new PuniContainerImageFailed({
      details: { reason: `${directory} has no Containerfile to build the image ${name} from` },
    });
  }
  const files = fileSystem
    .list(directory)
    .filter((entry) => entry.kind === 'file')
    .map((entry) => entry.name)
    .toSorted();
  const content = files.map((file) => `${file}\0${fileSystem.readText(join(directory, file))}`);
  const tag = `${name}:${sha256(content.join('\0')).slice(0, 12)}`;
  const known = processRunner.run(['docker', 'image', 'inspect', tag], { cwd: directory });
  if (known.kind === 'exited' && known.exitCode === 0) return tag;
  mustRun(
    processRunner,
    [
      'docker',
      'build',
      '--quiet',
      '--file',
      join(directory, 'Containerfile'),
      '--tag',
      tag,
      directory,
    ],
    directory,
  );
  return tag;
}
