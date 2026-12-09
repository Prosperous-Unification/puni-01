import {
  ideaRulesVersion,
  ideaSections,
  judgeIdeaBody,
  readRecordBody,
} from '@puni-monorepo/shared-records';
import type { PuniRepositoryRule } from '../finding';

/** An idea says what it is, why not now, and when it is a go; an empty section is a finding. */
export const judgeIdeaRecords: PuniRepositoryRule = {
  id: 'records.idea',
  since: ideaRulesVersion,
  remedy: `write what each of ${ideaSections.map((section) => `"## ${section}"`).join(', ')} asks; puni navigator idea add --body-file files a written body`,
  judge: ({ files, records }) =>
    records.list(files).flatMap(({ path, kind }) => {
      if (kind !== 'idea') return [];
      const body = readRecordBody(files.readText(path));
      if (body === undefined) return [];
      return judgeIdeaBody(body).map((message) => ({ path, message }));
    }),
};
