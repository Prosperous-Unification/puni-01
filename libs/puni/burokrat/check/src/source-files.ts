import { describeCause } from '@puni-monorepo/shared-failures';
import type { PuniOrFailure } from '@puni-monorepo/shared-failures';
import {
  PuniSourceReaderFailed,
  type PuniSourceReading,
  PuniSourceReaderFailedOnFile,
  PuniSourceUnreadable,
} from '@puni-monorepo/shared-checkout';
import type { PuniRuleReading } from './finding';

/**
 * A `PuniSourceUnreadable` is the file's fault and returned as its reason; any other failure of the
 * reader propagates, a `PuniSourceReaderFailed` as `PuniSourceReaderFailedOnFile`.
 */
export function tryReadSourceFile(
  { files, sources, registry }: PuniRuleReading,
  path: string,
): PuniOrFailure<{ readonly reading: PuniSourceReading }> | undefined {
  const reader = sources.readerOf(path, registry.rulesVersion);
  if (reader === undefined) return undefined;
  const text = files.readText(path);
  try {
    return { reading: reader.read(text) };
  } catch (caught) {
    if (caught instanceof PuniSourceReaderFailed) {
      throw new PuniSourceReaderFailedOnFile({
        details: { path, ...caught.details },
        cause: caught,
      });
    }
    if (!(caught instanceof PuniSourceUnreadable)) throw caught;
    return { failure: describeCause(caught) };
  }
}

/** `undefined` for an unreadable text too: `sources.read` names it, so no other rule judges the file. */
export function readSourceFile(
  reading: PuniRuleReading,
  path: string,
): PuniSourceReading | undefined {
  const read = tryReadSourceFile(reading, path);
  return read !== undefined && 'reading' in read ? read.reading : undefined;
}
