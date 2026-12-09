import {
  docTypeKey,
  type PuniRecordStatus,
  recordStatusRulesVersion,
  recordStatuses,
  recordDirectories,
  recordKinds,
} from '@puni-monorepo/shared-checkout';

export {
  firstStatuses,
  isRecordStatus,
  recordNameOf,
  statusDirectory,
  statusOfOutcome,
  planningRecordsRulesVersion,
  type PuniRecordStatus,
  recordStatusRulesVersion,
  recordStatuses,
  recordPlaceOf,
  type PuniRecordKind,
  recordDirectories,
  recordKinds,
} from '@puni-monorepo/shared-checkout';

/** `dash/` holds anything and is not inspected; `nav/` and `bur/` hold only kind directories. */
export const recordsTopLevel: Readonly<Record<string, 'file' | 'directory'>> = {
  '.github': 'directory',
  '.gitignore': 'file',
  'AGENTS.md': 'file',
  'CLAUDE.md': 'file',
  bur: 'directory',
  dash: 'directory',
  nav: 'directory',
  'puni.json': 'file',
};

export const recordTopicLimit = 5;

export const recordSummaryWordBudget = 30;

export const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

export const recordNamePattern = /^(\d{4}-\d{2}-\d{2})-([a-z0-9]+(?:-[a-z0-9]+)*)\.md$/u;

export const supersedesListRulesVersion = 6;

export const requiredRecordKeys = {
  kind: `one of ${recordKinds.join(', ')}, matching its directory (${recordKinds
    .map((kind) => `${recordDirectories[kind]} → ${kind}`)
    .join(', ')})`,
  title: 'non-empty text on one line',
  date: 'the YYYY-MM-DD date in the file name',
  commit: 'the code repository commit it was written against: 7 to 40 lower-case hex characters',
  topics: `1 to ${String(recordTopicLimit)} comma-separated topics, each lower-case letters and digits joined by single hyphens, no duplicates`,
  summary: `non-empty text on one line, at most ${String(recordSummaryWordBudget)} words`,
} as const;

/** The document type is optional: records filed before records declared it are records by their place. */
export const optionalRecordKeys = {
  supersedes: `the repository-relative path of the record this one replaces, or from rules version ${String(supersedesListRulesVersion)} of several, comma-separated`,
  'superseded-by': 'the repository-relative path of the record that replaces this one',
  [docTypeKey]: 'record, the document type every record declares',
} as const;

const instantForm = 'a UTC time to the second, YYYY-MM-DDTHH:MM:SSZ';
const authorForm =
  'h_<machine-host>/u_<user>/w_<workflow>/h_<harness>/m_<model>/e_<effort>, each letters, digits, ".", "_" and "-"';

export const statusRecordKeys = {
  status: `one of ${recordStatuses.join(', ')}, the directory it lies in`,
  'prev-status': `the status before this one, one of ${recordStatuses.join(', ')}, or none`,
  'status-changed-at': `${instantForm}, when it took its status`,
  'status-changed-by': authorForm,
  'created-at': `${instantForm}, on the day in the file name`,
  'created-by': authorForm,
  'updated-at': `${instantForm}, when anything in the file last changed`,
  'updated-by': authorForm,
} as const;

/**
 * The moves a record's status may make, the same for every kind: `changeStatus` refuses any other,
 * and the records check names a record whose `prev-status` and `status` are no such move.
 */
export const statusMoves: {
  readonly [From in PuniRecordStatus]: { readonly [To in PuniRecordStatus]?: true };
} = {
  '010-draft': {
    /** Its owner accepts the draft as what is to be done. */
    '020-confirmed': true,
    /** A draft another record replaces, or one dropped, closes without being confirmed. */
    '040-completed': true,
  },
  '020-confirmed': {
    /** A confirmed record its owner sends back for rework is a draft again. */
    '010-draft': true,
    /** Work on it starts, as a build claims a confirmed plan. */
    '030-in-progress': true,
    /** It is done without a tracked start, or another record replaces it. */
    '040-completed': true,
  },
  '030-in-progress': {
    /** Its work is done, as a build files its report. */
    '040-completed': true,
  },
  '040-completed': {
    /** A completed record whose work turns out unfinished is reopened. */
    '030-in-progress': true,
  },
};

export function isStatusMove(from: PuniRecordStatus, to: PuniRecordStatus): boolean {
  return statusMoves[from][to] === true;
}

/** In the order of `recordStatuses`. */
export function statusMovesFrom(from: PuniRecordStatus): readonly PuniRecordStatus[] {
  return recordStatuses.filter((to) => isStatusMove(from, to));
}

export function hasStatus(rules: number): boolean {
  return rules >= recordStatusRulesVersion;
}

export function requiredKeysAt(rules: number): Readonly<Record<string, string>> {
  if (!hasStatus(rules)) return requiredRecordKeys;
  const others = Object.entries(requiredRecordKeys).filter(([key]) => key !== 'date');
  return {
    [docTypeKey]: optionalRecordKeys[docTypeKey],
    ...Object.fromEntries(others),
    ...statusRecordKeys,
  };
}
