import { parseJson } from '@puni-monorepo/shared-checkout';
import { describeCause } from '@puni-monorepo/shared-failures';
import type { FileSystem } from '@puni-monorepo/shared-ports';
import type { ReplyFiles } from './contract';
import { ReplyFileUnreadable } from './failures';

/** What the reply files need of the host. */
export interface ReplyFilesRequirements {
  readonly fileSystem: FileSystem;
}

/** Reply files on the host's file system; one that cannot be read or parsed is {@link ReplyFileUnreadable}. */
export function createReplyFiles({ fileSystem }: ReplyFilesRequirements): ReplyFiles {
  return {
    read(path) {
      let text: string;
      try {
        text = fileSystem.readText(path);
      } catch (cause) {
        throw new ReplyFileUnreadable({
          details: { reason: `cannot read the reply ${path}: ${describeCause(cause)}` },
          cause,
        });
      }
      const parsed = parseJson(text);
      if ('problem' in parsed) {
        throw new ReplyFileUnreadable({
          details: { reason: `the reply ${path} ${parsed.problem}` },
        });
      }
      return parsed.value;
    },
  };
}
