import { posix } from 'node:path';
import { parseFrontMatter, planningSettingsDirectory } from '@puni-monorepo/shared-checkout';
import {
  ideaDataRulesVersion,
  groupDirectories,
  ideaRulesVersion,
  readRecordData,
  recordDataSchemas,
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

const kindsByCatalogRulesVersion = 20;

/**
 * The records AGENTS.md names every kind directory a rules version after the first brought, so an
 * agent reading where records go finds it; `puni burokrat repo upgrade` names `ideas/` itself.
 */
export const requireAgentsKinds: PuniRepositoryRule = {
  id: 'records.agents-kinds',
  since: ideaRulesVersion,
  until: kindsByCatalogRulesVersion,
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

/** AGENTS.md may name no kind: `records.layout` names them all to whoever files elsewhere. */
export const judgeAgentsKinds: PuniRepositoryRule = {
  id: 'records.agents-kinds',
  since: kindsByCatalogRulesVersion,
  remedy: 'name a directory records are filed in, or none',
  judge: ({ files, registry }) => {
    if (!files.exists('AGENTS.md')) return [];
    const [settingsGroup, settings = ''] = planningSettingsDirectory.split('/');
    const groups = groupDirectories(registry.rulesVersion);
    const named = files.readText('AGENTS.md').matchAll(/(?<![\w./-])(nav|bur)\/([\w-]+)/gu);
    return [...new Map([...named].map((match) => [match[0], match])).values()].flatMap(
      ([path, group = '', name = '']) => {
        const held = [...(groups.get(group) ?? []), ...(group === settingsGroup ? [settings] : [])];
        if (held.includes(name)) return [];
        const message = `names ${path}, where no record goes; ${group}/ holds only the directories ${held.join(', ')}`;
        return [{ path: 'AGENTS.md', message }];
      },
    );
  },
};

/**
 * From {@link ideaDataRulesVersion} a current idea holds a data block naming the day it is due and
 * its go conditions; `records.data` judges the block. A superseded idea keeps what it was filed with.
 */
export const requireIdeaData: PuniRepositoryRule = {
  id: 'records.idea-due',
  since: ideaDataRulesVersion,
  remedy:
    'file the idea again with puni navigator idea add --due DATE --condition TEXT and --supersedes naming this one',
  judge: ({ files, records }) =>
    records.list(files).flatMap(({ path, kind }) => {
      if (kind !== 'idea') return [];
      const text = files.readText(path);
      const frontMatter = parseFrontMatter(text);
      if (!('fields' in frontMatter)) return [];
      if (frontMatter.fields.some(({ key }) => key === 'superseded-by')) return [];
      const body = readRecordBody(text);
      if (body === undefined || readRecordData(kind, body, recordDataSchemas).kind !== 'none') {
        return [];
      }
      return [
        {
          path,
          message: 'holds no puni-data block naming the day it is due and its go conditions',
        },
      ];
    }),
};
