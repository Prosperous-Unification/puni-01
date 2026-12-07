import type { PuniRuleBreach, PuniRepositoryRule } from '../finding';
import { isGeneratedFile, readAttributes } from '../generated-files';
import { tryReadSourceFile } from '../source-files';

/** Names an unparsable file once and the other rules skip it, so one file never stops the check. */
export const judgeSourceReading: PuniRepositoryRule = {
  id: 'sources.read',
  since: 3,
  remedy: 'make the file one its language parses, as the message says',
  judge(reading) {
    const attributes = readAttributes(reading.files);
    return reading.files.listVisible(reading.scope).flatMap((path): PuniRuleBreach[] => {
      if (isGeneratedFile(attributes, path)) return [];
      const read = tryReadSourceFile(reading, path);
      return read !== undefined && 'failure' in read
        ? [{ path, message: `cannot be read as source: ${read.failure}` }]
        : [];
    });
  },
};
