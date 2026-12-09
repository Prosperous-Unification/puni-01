import { join, posix } from 'node:path';
import type { PuniFileSystem } from '@puni-monorepo/shared-ports';
import router from './bundled/puni/SKILL.md' with { type: 'text' };
import type { PuniCallStop } from '@puni-monorepo/shared-service';
import type { PuniSkillFilesResource, PuniSkillsInstallRequest } from './contract';
import { errnoOf } from '@puni-monorepo/shared-failures';

const retiredSkills = ['puni-plan', 'puni-build', 'puni-review', 'puni-converge', 'puni-workflow'];

function skillDirectories(platform: PuniSkillsInstallRequest['platform']): readonly string[] {
  if (platform === undefined) return ['.agents/skills', '.claude/skills'];
  return platform === 'claude' ? ['.claude/skills'] : ['.agents/skills'];
}

interface SkillFile {
  readonly path: string;
  readonly text: string;
}

function destination(
  fileSystem: PuniFileSystem,
  root: string,
  file: SkillFile,
): 'missing' | 'current' | { readonly conflict: string } {
  let directory = posix.dirname(file.path);
  const parents: string[] = [];
  while (directory !== '.') {
    parents.unshift(directory);
    directory = posix.dirname(directory);
  }
  for (const parent of parents) {
    const kind = fileSystem.stat(join(root, parent), 'no-follow');
    if (kind === 'absent') return 'missing';
    if (kind !== 'directory') return { conflict: `${parent} is a ${kind}, expected a directory` };
  }

  const target = join(root, file.path);
  const kind = fileSystem.stat(target, 'no-follow');
  if (kind === 'absent') return 'missing';
  if (kind !== 'file') return { conflict: `${file.path} is a ${kind}, expected a file` };
  return fileSystem.readText(target) === file.text
    ? 'current'
    : { conflict: `${file.path} differs from the bundled skill; move it aside to install` };
}

export function createSkillFiles({
  fileSystem,
}: PuniSkillFilesRequirements): PuniSkillFilesResource {
  return {
    install(root, platform) {
      const directories = skillDirectories(platform);
      const missing: SkillFile[] = [];
      for (const directory of directories) {
        const file = { path: `${directory}/puni/SKILL.md`, text: router };
        const status = destination(fileSystem, root, file);
        if (typeof status !== 'string') return { kind: 'defective', reason: status.conflict };
        if (status === 'missing') missing.push(file);
      }

      const created: string[] = [];
      for (const file of missing) {
        const outcome = writeMissing(fileSystem, root, file);
        if (outcome === 'written') created.push(file.path);
        else if (outcome !== 'current') return outcome;
      }
      const legacy = directories
        .flatMap((directory) => retiredSkills.map((name) => `${directory}/${name}`))
        .filter((path) => fileSystem.stat(join(root, path), 'no-follow') !== 'absent');
      return { kind: 'installed', created, legacy };
    },
  };
}

export interface PuniSkillFilesRequirements {
  readonly fileSystem: PuniFileSystem;
}

/** An overlapping install may publish identical contents first, but never replaces a file. */
function writeMissing(
  fileSystem: PuniFileSystem,
  root: string,
  file: SkillFile,
): 'current' | 'written' | Extract<PuniCallStop, { kind: 'defective' }> {
  const target = join(root, file.path);
  const status = destination(fileSystem, root, file);
  if (status === 'current') return status;
  if (typeof status !== 'string') return { kind: 'defective', reason: status.conflict };

  fileSystem.makeDirectory(join(root, posix.dirname(file.path)));
  try {
    fileSystem.writeNew(target, file.text);
    return 'written';
  } catch (caught) {
    if (errnoOf(caught) !== 'EEXIST') throw caught;
    const concurrent = destination(fileSystem, root, file);
    return concurrent === 'current'
      ? 'current'
      : { kind: 'defective', reason: `${file.path} changed during installation` };
  }
}
