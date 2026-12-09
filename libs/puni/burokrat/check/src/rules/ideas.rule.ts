import { posix } from 'node:path';
import {
  ideaRulesVersion,
  ideaSections,
  judgeIdeaBody,
  kindRulesVersion,
  readRecordBody,
  recordDirectories,
  recordKindsAt,
} from '@puni-monorepo/shared-records';
import type { PuniRepositoryRule } from '../finding';

/** An idea says what it is, why not now, and when it is a go; an empty section is a finding. */
export const judgeIdeaRecords: PuniRepositoryRule = {
  id: 'records.idea',
  since: ideaRulesVersion,
  remedy: `write what each of ${ideaSections.map((section) => `"## ${section}"`).join(', ')} asks, in that order`,
  judge: ({ files, records }) =>
    records.list(files).flatMap(({ path, kind }) => {
      if (kind !== 'idea') return [];
      const body = readRecordBody(files.readText(path));
      if (body === undefined) return [];
      return judgeIdeaBody(body).map((message) => ({ path, message }));
    }),
};

/**
 * The records AGENTS.md names every kind directory a rules version after the first brought, so an
 * agent reading where records go finds it; `puni burokrat repo upgrade` names `ideas/` itself.
 */
export const requireAgentsKinds: PuniRepositoryRule = {
  id: 'records.agents-kinds',
  since: ideaRulesVersion,
  remedy:
    'name the directory in the nav/ or bur/ line of the AGENTS.md layout, as puni burokrat repo init writes it',
  judge: ({ files, registry }) => {
    if (!files.exists('AGENTS.md')) return [];
    const agents = files.readText('AGENTS.md');
    return recordKindsAt(registry.rulesVersion)
      .filter((kind) => kindRulesVersion(kind) > 1)
      .map((kind) => `\`${posix.basename(recordDirectories[kind])}/\``)
      .filter((name) => !agents.includes(name))
      .map((name) => ({
        path: 'AGENTS.md',
        message: `does not name ${name}, a kind directory of records`,
      }));
  },
};
