import {
  docTypeKey,
  planStatusEpoch,
  planStatuses,
  recordDirectories,
  type RecordKind,
  recordKinds,
} from '@puni-monorepo/shared-checkout';

export {
  isPlanStatus,
  nameRecord,
  planDirectory,
  planningKindsEpoch,
  type PlanStatus,
  planStatusEpoch,
  planStatuses,
  placeRecord,
  type RecordKind,
  recordDirectories,
  recordKinds,
  recordKindsAt,
} from '@puni-monorepo/shared-checkout';

/**
 * The top level of a records repository: each allowed name and whether it is a directory.
 * `dash/` holds anything and is not inspected; `nav/` and `bur/` hold only kind directories.
 */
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

/** The most entries a record's `topics` may hold. */
export const recordTopicLimit = 5;

/** The most whitespace-separated words a record's `summary` may hold. */
export const recordSummaryWordBudget = 30;

/** Lower-case letters and digits separated by single hyphens: record slugs and topics. */
export const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

/** A record file name: `YYYY-MM-DD-<slug>.md`. */
export const recordNamePattern = /^(\d{4}-\d{2}-\d{2})-([a-z0-9]+(?:-[a-z0-9]+)*)\.md$/u;

/** The rules epoch from which a record's `supersedes` may name several records, all of its kind. */
export const supersedesListEpoch = 6;

/** The front-matter keys every record holds, each with the form a finding states. */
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

/**
 * The front-matter keys a record may hold, each with its form. The document type is optional
 * because records filed before records declared it are records by their place; its value is the
 * `docs.type` rule's.
 */
export const optionalRecordKeys = {
  supersedes: `the repository-relative path of the record this one replaces, or from rules epoch ${String(supersedesListEpoch)} of several, comma-separated`,
  'superseded-by': 'the repository-relative path of the record that replaces this one',
  [docTypeKey]: 'record, the document type every record declares',
} as const;

const instantForm = 'a UTC time to the second, YYYY-MM-DDTHH:MM:SSZ';
const authorForm =
  'h_<machine-host>/u_<user>/w_<workflow>/h_<harness>/m_<model>/e_<effort>, each letters, digits, ".", "_" and "-"';

/** The front-matter keys a plan holds from {@link planStatusEpoch} in place of `date`, each with its form. */
export const planRecordKeys = {
  status: `one of ${planStatuses.join(', ')}, the directory the plan lies in`,
  'prev-status': `the status before this one, one of ${planStatuses.join(', ')}, or none`,
  'status-changed-at': `${instantForm}, when it took its status`,
  'created-at': `${instantForm}, on the day in the file name`,
  'created-by': authorForm,
  'updated-at': `${instantForm}, when anything in the file last changed`,
  'updated-by': authorForm,
} as const;

/** Whether a record of `kind` holds {@link planRecordKeys} at the rules epoch `rules`. */
export function hasPlanFields(kind: RecordKind, rules: number): boolean {
  return kind === 'plan' && rules >= planStatusEpoch;
}

/** The front-matter keys a record of `kind` holds at the rules epoch `rules`, each with its form. */
export function requiredKeysOf(kind: RecordKind, rules: number): Readonly<Record<string, string>> {
  if (!hasPlanFields(kind, rules)) return requiredRecordKeys;
  const others = Object.entries(requiredRecordKeys).filter(([key]) => key !== 'date');
  return { ...Object.fromEntries(others), ...planRecordKeys };
}
