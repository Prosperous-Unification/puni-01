import {
  type PuniCheckoutEntry,
  compareBytes,
  planningSettingsDirectory,
  planningSettingsEpoch,
} from '@puni-monorepo/shared-checkout';
import {
  groupDirectoriesAt,
  isRecordStatus,
  nameRecord,
  planningKindsEpoch,
  recordDirectories,
  recordKinds,
  recordStatusEpoch,
  recordStatuses,
  recordsTopLevel,
  slugPattern,
} from '@puni-monorepo/shared-records';
import type { PuniRuleBreach, PuniRepositoryRule } from '../finding';

/**
 * The records layout, over the paths git shows: only the names in {@link recordsTopLevel} at the
 * top level, only kind directories in `nav/` and `bur/`, and only regular files directly in a
 * kind directory. `dash/` is not inspected. Ignored files and empty directories are invisible.
 * Its kind directories are those before {@link judgePlanningLayout}, which replaces it, starts.
 */
export const judgeRecordsLayout: PuniRepositoryRule = {
  id: 'records.layout',
  since: 1,
  until: planningKindsEpoch,
  remedy: 'move or remove it; the records AGENTS.md says where each kind of record goes',
  judge: ({ files }) => judgeLayout(files.listVisibleEntries(), planningKindsEpoch - 1),
};

/** {@link judgeRecordsLayout} with the kind directories of inspections and intents. */
export const judgePlanningLayout: PuniRepositoryRule = {
  id: judgeRecordsLayout.id,
  since: planningKindsEpoch,
  until: recordStatusEpoch,
  remedy: judgeRecordsLayout.remedy,
  judge: ({ files }) => judgeLayout(files.listVisibleEntries(), planningKindsEpoch),
};

/**
 * {@link judgePlanningLayout}, where a kind directory holds only those of the statuses of its kind,
 * each only regular files, and no record lies in two of them.
 */
export const judgeStatusLayout: PuniRepositoryRule = {
  id: judgeRecordsLayout.id,
  since: recordStatusEpoch,
  until: planningSettingsEpoch,
  remedy:
    'move or remove it; the records AGENTS.md says where each kind of record goes, and puni burokrat record status moves one',
  judge: ({ files }) => {
    const entries = files.listVisibleEntries();
    return [...judgeLayout(entries, recordStatusEpoch), ...judgeRepeated(entries)];
  },
};

/**
 * {@link judgeStatusLayout}, where `nav/` also holds the settings files of the planning workflows,
 * in {@link planningSettingsDirectory}.
 */
export const judgeSettingsLayout: PuniRepositoryRule = {
  id: judgeRecordsLayout.id,
  since: planningSettingsEpoch,
  remedy: judgeStatusLayout.remedy,
  judge: ({ files }) => {
    const entries = files.listVisibleEntries();
    return [...judgeLayout(entries, planningSettingsEpoch), ...judgeRepeated(entries)];
  },
};

/** The records of `entries` that lie in more than one status's directory. */
function judgeRepeated(entries: readonly PuniCheckoutEntry[]): PuniRuleBreach[] {
  const paths = new Map<string, string[]>();
  for (const { path } of entries) {
    const name = nameRecord(path);
    if (name !== path) paths.set(name, [...(paths.get(name) ?? []), path]);
  }
  return [...paths.values()].flatMap((same) =>
    same.length < 2
      ? []
      : [
          {
            path: same[0] ?? '.',
            about: same,
            message: `is the same record as ${same.slice(1).join(' and ')}; a record has one status`,
          },
        ],
  );
}

const [settingsTopName = '', settingsInner = ''] = planningSettingsDirectory.split('/');
const settingsTop = `${settingsTopName}/`;
const settingsGroup = planningSettingsDirectory;
const settingsFileName = /^[a-z0-9]+(?:-[a-z0-9]+)*\.json$/u;
const settingsMessage = `is not a settings file; ${planningSettingsDirectory}/ holds only <workflow>/<name>.json files, each name lower-case letters and digits joined by single hyphens`;

function judgeLayout(entries: readonly PuniCheckoutEntry[], rules: number): PuniRuleBreach[] {
  const groupDirectories = groupDirectoriesAt(rules);
  const found = new Map<string, string>();
  const allowedTop = Object.keys(recordsTopLevel).join(', ');
  for (const { path, kind } of entries) {
    const [top = '', inner = '', ...rest] = path.split('/');
    const expected = recordsTopLevel[top];
    if (expected === undefined) {
      found.set(top, `is not part of the records layout; the top level holds only ${allowedTop}`);
      continue;
    }
    if ((expected === 'directory') !== path.includes('/')) {
      found.set(top, `must be a ${expected}`);
      continue;
    }
    const isSettings = rules >= planningSettingsEpoch && `${top}/${inner}` === settingsGroup;
    if (isSettings) {
      const [workflow = '', name = '', ...below] = rest;
      if (!slugPattern.test(workflow) || below.length > 0 || kind !== 'file') {
        found.set(`${top}/${inner}/${workflow}`, settingsMessage);
      } else if (!settingsFileName.test(name)) found.set(path, settingsMessage);
      continue;
    }
    const names = [
      ...(groupDirectories.get(top) ?? []),
      ...(rules >= planningSettingsEpoch && `${top}/` === settingsTop ? [settingsInner] : []),
    ];
    if (names.length === 0) continue;
    if (rest.length === 0 || !names.includes(inner)) {
      const message = `is not a kind directory; ${top}/ holds only the directories ${names.join(', ')}`;
      found.set(`${top}/${inner}`, message);
      continue;
    }
    const message = 'is not a regular file; a kind directory holds only record files';
    const of = recordKinds.find((each) => recordDirectories[each] === `${top}/${inner}`);
    if (rules >= recordStatusEpoch && of !== undefined) {
      const [status = '', ...below] = rest;
      if (below.length === 0 || !isRecordStatus(status)) {
        const only = `${top}/${inner}/ holds only the directories ${recordStatuses.join(', ')}`;
        found.set(`${top}/${inner}/${status}`, `is not a status directory; ${only}`);
      } else if (below.length > 1) {
        found.set(`${top}/${inner}/${status}/${below[0] ?? ''}`, message);
      } else if (kind !== 'file') found.set(path, message);
      continue;
    }
    if (rest.length > 1) found.set(`${top}/${inner}/${rest[0] ?? ''}`, message);
    else if (kind !== 'file') found.set(path, message);
  }
  return [...found]
    .sort(([left], [right]) => compareBytes(left, right))
    .map(([path, message]) => ({ path, message }));
}
