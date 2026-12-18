import { posix } from 'node:path';
import type { PuniRecordKind } from '@puni-monorepo/shared-checkout';
import type { PuniRecordFile } from './contract';
import { PuniFinalReviewAmbiguous } from './failures';

/** The kind a build's final review is filed as. */
export const finalReviewKind = 'assessment-review' satisfies PuniRecordKind;

/**
 * The final review a build report cites as `cited`, found among `records` by its file name: the
 * review moves between status and kind directories after the report is filed, so the directory the
 * report names may no longer exist. Only {@link finalReviewKind} is searched, because file names are
 * unique only within a kind and a record of another kind may share the name.
 *
 * @throws PuniFinalReviewAmbiguous when two final reviews have the cited file name.
 */
export function finalReviewCitedAs(
  records: readonly PuniRecordFile[],
  cited: string,
): PuniRecordFile | undefined {
  const name = posix.basename(cited);
  const [found, other] = records.filter(
    ({ kind, path }) => kind === finalReviewKind && posix.basename(path) === name,
  );
  if (found !== undefined && other !== undefined) {
    throw new PuniFinalReviewAmbiguous({
      details: { cited, paths: [found.path, other.path] },
    });
  }
  return found;
}
