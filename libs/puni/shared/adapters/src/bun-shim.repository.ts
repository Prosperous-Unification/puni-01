import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import type { PuniHostState } from '@puni-monorepo/shared-ports';
import {
  bunShimDirectoryIn,
  PuniBunShimRefused,
  type PuniBunShimSource,
  type PuniBunShims,
  servicesRunVariables,
} from '@puni-monorepo/shared-test-services';

/** The C library whose `execv` lets the shim become the real bun, by platform. */
const libraryOfPlatform: Readonly<Partial<Record<NodeJS.Platform, string>>> = {
  linux: 'libc.so.6',
  darwin: '/usr/lib/libSystem.B.dylib',
};

// The shim's first line is `#!/usr/bin/env <real bun>`: a kernel passes it as one argument on
// Linux and splits it at spaces on macOS, and env reads a word with `=` as a variable.
const unsafeInShebang = /[\s=]/u;

function requireFixedPath(path: string, role: string): void {
  if (!isAbsolute(path)) {
    throw new PuniBunShimRefused({
      details: { path, problem: `the ${role} is not an absolute path` },
    });
  }
  if (unsafeInShebang.test(path)) {
    throw new PuniBunShimRefused({
      details: {
        path,
        problem: `the ${role} holds a space or an =, which the shim's first line cannot carry`,
      },
    });
  }
  if (!existsSync(path)) {
    throw new PuniBunShimRefused({ details: { path, problem: `no ${role} is there` } });
  }
}

/**
 * The shim's TypeScript: under the marker (`bun test`, a services target and no `command` lease
 * scope) it becomes the real bun running `dash ops services run` around that `bun test`; otherwise
 * it becomes the real bun with the same arguments. It becomes it through `execv`, so the process,
 * its exit code and the signals sent to it are the real bun's. A missing real bun is named by env
 * on the first line, before any of this runs.
 */
function shimSourceOf({ realBun, cliEntrypoint }: PuniBunShimSource, library: string): string {
  return `#!/usr/bin/env ${realBun}
// The bun shim of puni's shared test services, written by bun-shim.repository.ts.
import { dlopen, FFIType, ptr } from 'bun:ffi';

const realBun = ${JSON.stringify(realBun)};
const cliEntrypoint = ${JSON.stringify(cliEntrypoint)};
const args = process.argv.slice(2);
const target = process.env[${JSON.stringify(servicesRunVariables.target)}] ?? '';
const isUnderMarker =
  args[0] === 'test' &&
  target !== '' &&
  process.env[${JSON.stringify(servicesRunVariables.leaseScope)}] !== 'command';
const argv = isUnderMarker
  ? [realBun, cliEntrypoint, 'dash', 'ops', 'services', 'run', '--target', target, '--', realBun, ...args]
  : [realBun, ...args];

const libc = dlopen(${JSON.stringify(library)}, {
  execv: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
});
const words = argv.map((word) => Buffer.from(\`\${word}\\0\`));
const table = new BigUint64Array(words.length + 1);
for (const [index, word] of words.entries()) table[index] = BigInt(ptr(word));
libc.symbols.execv(ptr(words[0]), ptr(table));
console.error(\`bun shim: \${realBun}, the real bun this shim was written with, could not be run\`);
process.exit(127);
`;
}

/** Writes the bun shim under `shims` of puni's state directory, owner-only. */
export function createBunShims({ hostState }: { hostState: PuniHostState }): PuniBunShims {
  return {
    writeBunShim(source) {
      requireFixedPath(source.realBun, 'real bun');
      requireFixedPath(source.cliEntrypoint, "puni CLI's entry point");
      const library = libraryOfPlatform[process.platform];
      if (library === undefined) {
        throw new PuniBunShimRefused({
          details: {
            path: source.realBun,
            problem: `the shim cannot replace itself with it on ${process.platform}, which has no C library named here`,
          },
        });
      }
      const directory = bunShimDirectoryIn(hostState.directory());
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      chmodSync(directory, 0o700);
      const shim = join(directory, 'bun');
      const text = shimSourceOf(source, library);
      if (existsSync(shim) && readFileSync(shim, 'utf8') === text) {
        chmodSync(shim, 0o700);
        return directory;
      }
      const written = `${shim}.${String(process.pid)}.tmp`;
      writeFileSync(written, text, { mode: 0o700 });
      renameSync(written, shim);
      return directory;
    },
  };
}
