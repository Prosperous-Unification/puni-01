import { join } from 'node:path';
import type { PuniFileSystem, PuniProcessRunner } from '@puni-monorepo/shared-ports';
import { sha256 } from '@puni-monorepo/shared-workflow';

/** What building an image needs from the host. */
export interface PuniContainerImageRequirements {
  readonly processRunner: PuniProcessRunner;
  readonly fileSystem: PuniFileSystem;
}

/**
 * Runs `argv` and answers its standard output.
 *
 * @throws naming the command and what it said when it does not start or exits other than 0.
 */
export function mustRun(
  processRunner: PuniProcessRunner,
  argv: readonly string[],
  cwd = '/',
): string {
  const done = processRunner.run(argv, { cwd });
  if (done.kind === 'unstarted')
    throw new Error(`${argv[0] ?? ''} could not start: ${done.reason}`);
  if (done.exitCode !== 0) {
    const said = `${done.stderr}${done.stdout}`.trim().split('\n').slice(-5).join('\n');
    throw new Error(`${argv.slice(0, 3).join(' ')} exited ${String(done.exitCode)}: ${said}`);
  }
  return done.stdout;
}

/**
 * The tag of the image `name` built from `directory`, which holds a `Containerfile`: `name:` and
 * the first 12 hex digits of the SHA-256 of every file there, by name. The image is built when no
 * image has that tag, so a change to any file builds a new one and an unchanged one is reused.
 *
 * @throws naming the directory when it has no `Containerfile`, or the build when it fails.
 */
export function ensureImage(
  { processRunner, fileSystem }: PuniContainerImageRequirements,
  name: string,
  directory: string,
): string {
  if (!fileSystem.exists(join(directory, 'Containerfile'))) {
    throw new Error(`${directory} has no Containerfile to build the image ${name} from`);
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
