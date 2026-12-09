import { parseJson } from '@puni-monorepo/shared-checkout';
import { describeCause, scrubbedFields } from '@puni-monorepo/shared-failures';
import type { PuniFileSystem } from '@puni-monorepo/shared-ports';
import type { PuniJsonFilesResource } from './contract';
import { PuniJsonFileUnreadable } from './failures';

export interface PuniJsonFilesRequirements {
  readonly fileSystem: PuniFileSystem;
}

/**
 * A line is appended by writing the whole file again with it at the end, its failure text
 * scrubbed as it is written.
 */
export function createJsonFiles({ fileSystem }: PuniJsonFilesRequirements): PuniJsonFilesResource {
  return {
    read(path, role) {
      let text: string;
      try {
        text = fileSystem.readText(path);
      } catch (cause) {
        throw new PuniJsonFileUnreadable({
          details: { reason: `cannot read ${role} ${path}: ${describeCause(cause)}` },
          cause,
        });
      }
      const parsed = parseJson(text);
      if ('problem' in parsed) {
        throw new PuniJsonFileUnreadable({
          details: { reason: `${role} ${path} ${parsed.problem}` },
        });
      }
      return parsed.value;
    },
    appendLine(path, value) {
      const before = fileSystem.exists(path) ? fileSystem.readText(path) : '';
      fileSystem.write(path, `${before}${JSON.stringify(scrubbedFields(value))}\n`);
    },
  };
}
