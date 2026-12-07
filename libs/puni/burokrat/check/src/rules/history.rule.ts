import { repositoryNameOf } from '@puni-monorepo/shared-checkout';
import { isTypedDocumentation } from '../docs';
import type { PuniRuleBreach, PuniRepositoryRule, PuniRuleReading } from '../finding';

function findDates(
  { files, scope }: PuniRuleReading,
  isJudged: (path: string) => boolean,
): PuniRuleBreach[] {
  return files
    .listVisible(scope)
    .filter(isJudged)
    .flatMap((path) =>
      files
        .readText(path)
        .split('\n')
        .flatMap((line, index) =>
          [...line.matchAll(/\b\d{4}-\d{2}-\d{2}\b/gu)].map((date) => ({
            path,
            message: `line ${String(index + 1)} holds the date ${date[0]}`,
          })),
        ),
    );
}

const datesRemedy = 'say what is true now without the date; history belongs in a record';

export const forbidDates: PuniRepositoryRule = {
  id: 'history.date',
  since: 1,
  until: 4,
  remedy: datesRemedy,
  judge: (reading) => findDates(reading, (path) => path.endsWith('.md')),
};

/** Only typed documentation: product documentation may date a release. */
export const forbidTypedDates: PuniRepositoryRule = {
  id: 'history.date',
  since: 4,
  remedy: datesRemedy,
  judge: (reading) => findDates(reading, (path) => isTypedDocumentation(reading.files, path)),
};

/** Judges visible files, tracked or not, so staging a file never changes the result. */
export const confineRecordsName: PuniRepositoryRule = {
  id: 'history.records',
  since: 1,
  remedy: 'remove the name; AGENTS.md alone says where the records live',
  judge({ files, registry, scope }) {
    const records = repositoryNameOf(registry.repos['system-records']);
    const exempt: readonly string[] = ['AGENTS.md', 'CLAUDE.md', 'puni.json'];
    return files
      .listVisible(scope)
      .filter((path) => !exempt.includes(path))
      .filter((path) => files.readText(path).includes(records))
      .map((path) => ({ path, message: `names the records repository ${records}` }));
  },
};
