import { dirname, join, resolve } from 'node:path';
import type { FileSystem, RepositoryRegistryResource } from './contract';
import { CheckoutMissing, RegistryMissing } from './failures';
import { nameRepository, parseRegistry } from './registry';
import { readOrRefuse } from './unreadable';
import { peerOrigins } from './worktree-origin';

/** The {@link RepositoryRegistryResource} over `fileSystem`. */
export function createRepositoryRegistry({
  fileSystem,
}: {
  fileSystem: FileSystem;
}): RepositoryRegistryResource {
  return {
    locate(cwd) {
      let directory = resolve(cwd);
      for (;;) {
        const file = join(directory, 'puni.json');
        if (fileSystem.stat(file, 'no-follow') === 'file') {
          const text = readOrRefuse(file, () => fileSystem.readText(file));
          const registry = parseRegistry(text, file);
          return { root: directory, type: registry.thisType, registry };
        }
        const parent = dirname(directory);
        if (parent === directory) {
          throw new RegistryMissing({ details: { rule: 'repository.root', path: '.', cwd } });
        }
        directory = parent;
      }
    },
    resolve(found, type) {
      if (type === found.type) return found;
      const entry = found.registry.repos[type];
      const name = nameRepository(entry);
      const beside = peerOrigins(fileSystem, found.root).map((origin) =>
        join(dirname(origin), name),
      );
      const root = beside.find((path) => fileSystem.stat(path, 'no-follow') === 'directory');
      if (root === undefined) {
        throw new CheckoutMissing({
          details: {
            rule: 'repository.checkout',
            path: '.',
            type,
            root: beside[0] ?? join(dirname(found.root), name),
            url: entry.remote.url,
          },
        });
      }
      return { root, type, registry: found.registry };
    },
  };
}
