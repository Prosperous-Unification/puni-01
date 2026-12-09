import {
  docTypeKey,
  type PuniRecordStatus,
  recordStatusRulesVersion,
  recordStatuses,
  recordDirectories,
  recordKinds,
  kindRulesVersion,
  recordKindsAt,
  type PuniRecordKind,
} from '@puni-monorepo/shared-checkout';
import { PuniRecordKindUnpinned } from './failures';

export {
  ideaRulesVersion,
  ideaDataRulesVersion,
  ideaSections,
  kindRulesVersion,
  recordKindsAt,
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

function describeKinds(kinds: readonly PuniRecordKind[]): string {
  const places = kinds.map((kind) => `${recordDirectories[kind]} → ${kind}`).join(', ');
  return `one of ${kinds.join(', ')}, matching its directory (${places})`;
}

export const requiredRecordKeys = {
  kind: describeKinds(recordKinds),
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

/** The moves a status may make, for every kind, each with why it is allowed; `changeStatus` refuses others and the records check names them. */
const statusMoves: {
  readonly [From in PuniRecordStatus]: { readonly [To in PuniRecordStatus]?: string };
} = {
  '010-draft': {
    '020-confirmed': 'its owner accepts the draft as what is to be done',
    '040-completed': 'a draft another record replaces, or one dropped, closes unconfirmed',
  },
  '020-confirmed': {
    '010-draft': 'its owner sends a confirmed record back for rework',
    '030-in-progress': 'work on it starts, as a build claims a confirmed plan',
    '040-completed': 'it is done without a tracked start, or another record replaces it',
  },
  '030-in-progress': {
    '040-completed': 'its work is done, as a build files its report',
  },
  '040-completed': {
    '030-in-progress': 'its work turns out unfinished, so it is reopened',
  },
};

export function isStatusMove(from: PuniRecordStatus, to: PuniRecordStatus): boolean {
  return statusMoves[from][to] !== undefined;
}

export function statusMovesFrom(from: PuniRecordStatus): readonly PuniRecordStatus[] {
  return recordStatuses.filter((to) => isStatusMove(from, to));
}

export function hasStatus(rules: number): boolean {
  return rules >= recordStatusRulesVersion;
}

/** The keys a record needs at `rules`, the kind among those that rules version holds. */
export function requiredKeysAt(rules: number): Readonly<Record<string, string>> {
  const required = { ...requiredRecordKeys, kind: describeKinds(recordKindsAt(rules)) };
  if (!hasStatus(rules)) return required;
  const others = Object.entries(required).filter(([key]) => key !== 'date');
  return {
    [docTypeKey]: optionalRecordKeys[docTypeKey],
    ...Object.fromEntries(others),
    ...statusRecordKeys,
  };
}

/** Refuses a record of a kind that the pinned rules version does not hold yet. */
export function requireKindAt(kind: PuniRecordKind, rulesVersion: number): void {
  const since = kindRulesVersion(kind);
  if (rulesVersion < since) {
    throw new PuniRecordKindUnpinned({ details: { kind, since, pinned: rulesVersion } });
  }
}
