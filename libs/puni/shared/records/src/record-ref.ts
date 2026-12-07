import { sha256 } from '@puni-monorepo/shared-workflow';
import { PuniRecordFrontMatterUnreadable } from './failures';
import { readRecordBody } from './record-text';

/** A filed record as another record names it. */
export interface PuniRecordRef {
  /** The record's repository-relative path. */
  readonly path: string;
  /**
   * The SHA-256, as lower-case hex, of everything after the record's front matter, so the
   * `superseded-by` line a filed record may gain never changes it.
   */
  readonly digest: string;
}

/**
 * The {@link PuniRecordRef} of the record at `path` holding `text`.
 *
 * @throws PuniRecordFrontMatterUnreadable when its front matter does not parse.
 */
export function referToRecord(path: string, text: string): PuniRecordRef {
  const body = readRecordBody(text);
  if (body === undefined) throw new PuniRecordFrontMatterUnreadable({ details: { path } });
  return { path, digest: sha256(body) };
}
