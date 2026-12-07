import { sha256 } from '@puni-monorepo/shared-workflow';
import { PuniRecordFrontMatterUnreadable } from './failures';
import { readRecordBody } from './record-text';

export interface PuniRecordRef {
  readonly path: string;
  /** Of everything after the front matter, so the `superseded-by` line a record may gain never changes it. */
  readonly digest: string;
}

export function referToRecord(path: string, text: string): PuniRecordRef {
  const body = readRecordBody(text);
  if (body === undefined) throw new PuniRecordFrontMatterUnreadable({ details: { path } });
  return { path, digest: sha256(body) };
}
