import { join } from 'node:path';
import type { PuniFileSystem, PuniProcessRunner } from '@puni-monorepo/shared-ports';
import type { PuniDesignAppResource } from './contract';
import { PuniUiDesignAppAbsent } from './failures';

const program = 'apps/puni/ui/design/src/main.ts';
const checkProgram = 'apps/puni/ui/design/src/design-check.ts';

export function createDesignApp({
  fileSystem,
  processRunner,
}: {
  readonly fileSystem: PuniFileSystem;
  readonly processRunner: PuniProcessRunner;
}): PuniDesignAppResource {
  const requireProgram = (root: string, path: string) => {
    if (fileSystem.stat(join(root, path), 'follow') !== 'file') {
      throw new PuniUiDesignAppAbsent({ details: { path } });
    }
  };
  return {
    writeDesignSystem(root, { title, out }) {
      requireProgram(root, program);
      // As --name=value, a value that starts with a dash stays a value.
      const options = [
        ...(out === undefined ? [] : [`--out=${out}`]),
        ...(title === undefined ? [] : [`--title=${title}`]),
      ];
      return processRunner.runAttached(['bun', program, ...options], { cwd: root });
    },
    checkDesign(root, cwd, paths) {
      requireProgram(root, checkProgram);
      // After --, a path that starts with a dash stays a path.
      return processRunner.runAttached(['bun', join(root, checkProgram), '--', ...paths], { cwd });
    },
  };
}
