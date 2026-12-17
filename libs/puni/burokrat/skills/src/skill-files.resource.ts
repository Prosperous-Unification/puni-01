import { join, posix } from 'node:path';
import type { PuniFileSystem } from '@puni-monorepo/shared-ports';
import router from './bundled/puni/SKILL.md' with { type: 'text' };
import type { PuniCallStop } from '@puni-monorepo/shared-service';
import type { PuniSkillFilesResource, PuniSkillsInstallRequest } from './contract';
import { errnoOf } from '@puni-monorepo/shared-failures';
import { sha256 } from '@puni-monorepo/shared-workflow';

/** SHA-256 of each earlier router shipped on the default branch, including its final newline. */
const shippedRouterDigests = new Set([
  '6a0f7798aecf200ca7eaa69a1e3420fc44b18475ef7d84d6be4ba8d835197dae',
  '2d262d9abc499d29e92c9f0bef4e1ca8686a7dc23b0fdc87a19502faab532537',
  'e2e9f629f5087e6350811fb07151e8949fd4b5dc333c359fc782648e7b18bc30',
  'd1e7c76aa205b2733d0f287b72e140417dae9620619251b1d152ba9d232e3c98',
  'a49214a7825a34858f63bc41d6bea63674dd31ed7f243bd99be3e6c4ac222776',
  '075772ca4df95504f7f78f64575db4d7563c012b6f6ba4253acb234f76533d6d',
  'c90662e13c3dc68730b3d0e90af9298be3680217cdc2e34ddbb83a6d71124e55',
  'e7cb30bc2b167aa9dbb4d43fb51922a17a2afb3ac110337df303eaa722065fd0',
  '17b82c69b01c28faa9645bed3ecf08c6f929645068e0a8cb95b984ab12e835c6',
  'feff8ba0ee652248e92d40a842057c4b54117c1767acb3b0c026f8ee24867333',
  '1ebdc41bec3dff32a31a346850f5e89d86db06ab21f883b25511168c1beee384',
]);

const retiredSkills = ['puni-plan', 'puni-build', 'puni-review', 'puni-converge', 'puni-workflow'];

function skillDirectories(platform: PuniSkillsInstallRequest['platform']): readonly string[] {
  if (platform === undefined) return ['.agents/skills', '.claude/skills'];
  return platform === 'claude' ? ['.claude/skills'] : ['.agents/skills'];
}

export function routerPaths(platform: PuniSkillsInstallRequest['platform']): readonly string[] {
  return skillDirectories(platform).map((directory) => `${directory}/puni/SKILL.md`);
}

interface SkillFile {
  readonly path: string;
  readonly text: string;
}

function destination(
  fileSystem: PuniFileSystem,
  root: string,
  file: SkillFile,
): 'missing' | 'current' | 'shipped' | { readonly conflict: string } {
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
  const installed = fileSystem.readText(target);
  if (installed === file.text) return 'current';
  if (shippedRouterDigests.has(sha256(installed))) return 'shipped';
  return {
    conflict: `${file.path} contains local changes. Move it aside, rerun puni burokrat skills install, then compare your saved copy with the installed router.`,
  };
}

export function createSkillFiles({
  fileSystem,
}: PuniSkillFilesRequirements): PuniSkillFilesResource {
  return {
    install(root, platform) {
      const pending: SkillFile[] = [];
      for (const path of routerPaths(platform)) {
        const file = { path, text: router };
        const status = destination(fileSystem, root, file);
        if (typeof status !== 'string') return { kind: 'defective', reason: status.conflict };
        if (status !== 'current') pending.push(file);
      }

      const created: string[] = [];
      const updated: string[] = [];
      for (const file of pending) {
        const outcome = installRouter(fileSystem, root, file);
        if (outcome === 'created') created.push(file.path);
        else if (outcome === 'updated') updated.push(file.path);
        else if (outcome !== 'current') return outcome;
      }
      const legacy = skillDirectories(platform)
        .flatMap((directory) => retiredSkills.map((name) => `${directory}/${name}`))
        .filter((path) => fileSystem.stat(join(root, path), 'no-follow') !== 'absent');
      return { kind: 'installed', created, updated, legacy };
    },
  };
}

export interface PuniSkillFilesRequirements {
  readonly fileSystem: PuniFileSystem;
}

/** Recheck each file after preflight so an intervening edit is seen before installation. */
function installRouter(
  fileSystem: PuniFileSystem,
  root: string,
  file: SkillFile,
): 'current' | 'created' | 'updated' | Extract<PuniCallStop, { kind: 'defective' }> {
  const target = join(root, file.path);
  const status = destination(fileSystem, root, file);
  if (status === 'current') return status;
  if (typeof status !== 'string') return { kind: 'defective', reason: status.conflict };
  if (status === 'shipped') {
    fileSystem.write(target, file.text);
    return 'updated';
  }

  fileSystem.makeDirectory(join(root, posix.dirname(file.path)));
  try {
    fileSystem.writeNew(target, file.text);
    return 'created';
  } catch (caught) {
    if (errnoOf(caught) !== 'EEXIST') throw caught;
    const concurrent = destination(fileSystem, root, file);
    return concurrent === 'current'
      ? 'current'
      : { kind: 'defective', reason: `${file.path} changed during installation` };
  }
}
