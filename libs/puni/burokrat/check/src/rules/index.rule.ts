import {
  formatMapCommand,
  generatedIndexDirectory,
  repositoryScope,
  indexWordBudget,
  judgePurposes,
  listPartitions,
  type PuniMapLevel,
  type PuniMapLineKind,
  type PuniMapSources,
  readPuniCommandWords,
  readMapSources,
  readWhenRemedy,
  renderMapLevels,
  sectionRemedy,
  type PuniMapSourceDefect,
} from '@puni-monorepo/shared-checkout';
import type { PuniRuleBreach, PuniRepositoryRule, PuniRuleReading } from '../finding';

function readSources({ files, projectSources, registry }: PuniRuleReading): PuniMapSources {
  return readMapSources(files, projectSources, registry.rules);
}

function argumentOf(level: PuniMapLevel): string | undefined {
  if (level.kind === 'root') return undefined;
  return level.kind === 'section' ? level.section.directory : level.path;
}

function remedyFor(level: PuniMapLevel, kind: PuniMapLineKind | undefined, hints: string): string {
  const partition = level.kind === 'partition' ? level.path : '';
  switch (kind) {
    case 'projects':
      return `place some of its projects in a partition below ${partition} (${hints}) and give that partition a purpose in this-repo-partition-read-when of puni.json, or shorten their read-when`;
    case 'children':
      return `shorten the purposes of the partitions below ${partition} in this-repo-partition-read-when of puni.json, or group them under an intermediate partition`;
    case 'partitions':
      return 'shorten the purposes of the top-level partitions in this-repo-partition-read-when of puni.json, or group them under fewer top-level partitions';
    case 'sections':
      return 'shorten the purposes of the wiki sections (wikiSections), or merge sections';
    case 'pages':
    case undefined:
      return level.kind === 'section'
        ? `shorten the read-when of the pages in wiki/${level.section.directory}/, or merge pages`
        : 'shorten the read-when of the pages directly in wiki/, merge them, or move them into a section';
  }
}

export const limitIndexWords: PuniRepositoryRule = {
  id: 'index.words',
  since: 2,
  remedy: `shorten what the level lists until it prints at most ${String(indexWordBudget)} words`,
  judge(reading) {
    const sources = readSources(reading);
    const purposes = reading.registry.partitionReadWhen;
    if (sources.defects.length > 0) return [];
    if (listPartitions(sources.projects).some((shown) => !purposes.has(shown))) return [];
    const invocation = readPuniCommandWords(reading.files);
    const hints = [...new Set(reading.projectSources.map((source) => source.placementHint))].join(
      '; ',
    );
    return renderMapLevels({ ...sources, purposes, invocation }).flatMap(
      ({ level, words, largest }): PuniRuleBreach[] => {
        if (words <= indexWordBudget) return [];
        const command = formatMapCommand(invocation, argumentOf(level));
        const what =
          level.kind === 'root'
            ? 'the root map'
            : level.kind === 'section'
              ? `the map of section ${level.section.directory}`
              : `the map of partition ${level.path}`;
        return [
          {
            path: level.kind === 'partition' ? 'puni.json' : 'wiki',
            message: `${what} (\`${command}\`) prints ${String(words)} words; at most ${String(indexWordBudget)}`,
            remedy: remedyFor(level, largest, hints),
          },
        ];
      },
    );
  },
};

export const requirePurposes: PuniRepositoryRule = {
  id: 'index.purpose',
  since: 2,
  remedy:
    'give each partition the map shows a purpose in this-repo-partition-read-when of puni.json, a phrase completing "Read this when …", and remove each purpose of a partition no project is placed in',
  judge(reading) {
    const sources = readSources(reading);
    return judgePurposes(
      sources.projects,
      reading.registry.partitionReadWhen,
      sources.defects.length === 0,
    ).map(({ message, remedy }) => ({ path: 'puni.json', message, remedy }));
  },
};

const generatedIndexFile = `${generatedIndexDirectory}/index.md`;

export const forbidGeneratedIndex: PuniRepositoryRule = {
  id: 'index.leftover',
  since: 2,
  remedy: `run \`git rm -r ${generatedIndexDirectory}\`, then replace each \`${generatedIndexFile}\` in AGENTS.md and README.md with \`${formatMapCommand('puni')}\``,
  judge({ files }) {
    const left = files
      .listVisible(repositoryScope)
      .filter((path) => path.startsWith(`${generatedIndexDirectory}/`));
    if (left.length === 0) return [];
    return [
      {
        path: generatedIndexDirectory,
        message: `holds ${String(left.length)} ${left.length === 1 ? 'file' : 'files'} an older puni generated; \`${formatMapCommand('puni')}\` prints the map instead`,
      },
    ];
  },
};

function judgeSources(topic: PuniMapSourceDefect['topic']): PuniRepositoryRule['judge'] {
  return (reading) =>
    readSources(reading)
      .defects.filter((defect) => defect.topic === topic)
      .map(({ path, message, remedy }) => ({ path, message, remedy }));
}

/** The root project judges every source: its check reads every project's files. */
export const requireReadWhen: PuniRepositoryRule = {
  id: 'index.read-when',
  since: 1,
  remedy: readWhenRemedy,
  judge: judgeSources('read-when'),
};

export const requireReadFirst: PuniRepositoryRule = {
  id: 'index.read-first',
  since: 1,
  remedy: 'name a regular file inside the project as the file to read first',
  judge: judgeSources('read-first'),
};

export const requireScope: PuniRepositoryRule = {
  id: 'index.scope',
  since: 1,
  remedy: 'give the project one partition of the map, as its project source says',
  judge: judgeSources('scope'),
};

export const requireSection: PuniRepositoryRule = {
  id: 'index.section',
  since: 1,
  until: 4,
  remedy: sectionRemedy,
  judge: judgeSources('section'),
};
