import {
  type PuniCheckoutEntry,
  compareBytes,
  planningSettingsDirectory,
  planningSettingsRulesVersion,
} from '@puni-monorepo/shared-checkout';
import {
  groupDirectories,
  ideaRulesVersion,
  isRecordStatus,
  recordNameOf,
  recordDirectories,
  recordKinds,
  recordStatuses,
  recordsTopLevel,
  slugPattern,
} from '@puni-monorepo/shared-records';
import type { PuniRuleBreach, PuniRepositoryRule, PuniRuleReading } from '../finding';

const layoutRemedy =
  'move or remove it; the records AGENTS.md says where each kind of record goes, and puni burokrat record status moves one';

function judgeRecordsLayout({ files, registry }: PuniRuleReading): readonly PuniRuleBreach[] {
  const entries = files.listVisibleEntries();
  return [...judgeLayout(entries, registry.rulesVersion), ...judgeRepeated(entries)];
}

export const judgeSettingsLayout: PuniRepositoryRule = {
  id: 'records.layout',
  since: planningSettingsRulesVersion,
  until: ideaRulesVersion,
  remedy: layoutRemedy,
  judge: judgeRecordsLayout,
};

/** From {@link ideaRulesVersion} `nav/` also holds `ideas/`. */
export const judgeIdeasLayout: PuniRepositoryRule = {
  id: 'records.layout',
  since: ideaRulesVersion,
  remedy: layoutRemedy,
  judge: judgeRecordsLayout,
};

function judgeRepeated(entries: readonly PuniCheckoutEntry[]): PuniRuleBreach[] {
  const paths = new Map<string, string[]>();
  for (const { path } of entries) {
    const name = recordNameOf(path);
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

function judgeLayout(
  entries: readonly PuniCheckoutEntry[],
  rulesVersion: number,
): PuniRuleBreach[] {
  const groups = groupDirectories(rulesVersion);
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
    const isSettings = `${top}/${inner}` === settingsGroup;
    if (isSettings) {
      const [workflow = '', name = '', ...below] = rest;
      if (!slugPattern.test(workflow) || below.length > 0 || kind !== 'file') {
        found.set(`${top}/${inner}/${workflow}`, settingsMessage);
      } else if (!settingsFileName.test(name)) found.set(path, settingsMessage);
      continue;
    }
    const names = [
      ...(groups.get(top) ?? []),
      ...(`${top}/` === settingsTop ? [settingsInner] : []),
    ];
    if (names.length === 0) continue;
    if (rest.length === 0 || !names.includes(inner)) {
      const message = `is not a kind directory; ${top}/ holds only the directories ${names.join(', ')}`;
      found.set(`${top}/${inner}`, message);
      continue;
    }
    const message = 'is not a regular file; a kind directory holds only record files';
    const of = recordKinds.find((each) => recordDirectories[each] === `${top}/${inner}`);
    if (of !== undefined) {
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
