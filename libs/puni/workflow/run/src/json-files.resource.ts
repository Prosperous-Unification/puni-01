import { parseJson } from '@puni-monorepo/shared-checkout';
import { describeCause } from '@puni-monorepo/shared-failures';
import type { PuniFileSystem } from '@puni-monorepo/shared-ports';
import type { PuniJsonFilesResource } from './contract';
import { PuniJsonFileUnreadable } from './failures';

/** What the JSON files a call reads need of the host. */
export interface PuniJsonFilesRequirements {
  readonly fileSystem: PuniFileSystem;
}

/**
 * The JSON files a call reads, such as a reply or a step manifest, on the host's file system; one
 * that cannot be read or parsed is {@link PuniJsonFileUnreadable}, naming the file by its role. A line
 * is appended by writing the file again with it at the end.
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
      fileSystem.write(path, `${before}${JSON.stringify(value)}\n`);
    },
  };
}
