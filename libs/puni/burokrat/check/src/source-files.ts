import type { PuniOrFailure } from '@puni-monorepo/shared-failures';
import {
  PuniSourceReaderFailed,
  type PuniSourceReading,
  PuniSourceReaderFailedOnFile,
  PuniSourceUnreadable,
} from '@puni-monorepo/shared-checkout';
import type { PuniRuleReading } from './finding';

/**
 * What the source reader of the repository's pin reads in the file at `path`, or why its text
 * cannot be read: `undefined` when no reader reads the file at the pin, else the reading, or the
 * reason of the `PuniSourceUnreadable` its reader threw. Any other failure of the reader is no fault
 * of the file and propagates: a `PuniSourceReaderFailed` as the `PuniSourceReaderFailedOnFile` naming the
 * file, and anything else, as the `PuniSourceReaderUnusable` of a reader without its compiler, as
 * thrown.
 */
export function tryReadSourceFile(
  { files, sources, registry }: PuniRuleReading,
  path: string,
): PuniOrFailure<{ readonly reading: PuniSourceReading }> | undefined {
  const reader = sources.readerOf(path, registry.rules);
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
    return { failure: caught.message };
  }
}

/**
 * The reading of the file at `path` (see {@link tryReadSourceFile}), `undefined` when no reader
 * reads it at the pin or its text cannot be read: the `sources.read` rule names that failure, so
 * no other rule judges the file.
 */
export function readSourceFile(
  reading: PuniRuleReading,
  path: string,
): PuniSourceReading | undefined {
  const read = tryReadSourceFile(reading, path);
  return read !== undefined && 'reading' in read ? read.reading : undefined;
}
