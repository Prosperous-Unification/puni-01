import { join } from 'node:path';
import type { PuniFileSystem, PuniProcessRunner } from '@puni-monorepo/shared-ports';
import type { PuniDesignAppResource } from './contract';
import { PuniUiDesignAppAbsent } from './failures';

const program = 'apps/puni/ui/design/src/main.ts';

export function createDesignApp({
  fileSystem,
  processRunner,
}: {
  readonly fileSystem: PuniFileSystem;
  readonly processRunner: PuniProcessRunner;
}): PuniDesignAppResource {
  return {
    writeDesignSystem(root, { title, out }) {
      if (fileSystem.stat(join(root, program), 'follow') !== 'file') {
        throw new PuniUiDesignAppAbsent({ details: { path: program } });
      }
      // As --name=value, a value that starts with a dash stays a value.
      const options = [
        ...(out === undefined ? [] : [`--out=${out}`]),
        ...(title === undefined ? [] : [`--title=${title}`]),
      ];
      return processRunner.runAttached(['bun', program, ...options], { cwd: root });
    },
  };
}
