import { posix } from 'node:path';

/** Lives with the checkout because a records checkout writes only inside these directories. */
export const recordDirectories = {
  plan: 'nav/plans',
  research: 'nav/research',
  idea: 'nav/ideas',
  adr: 'bur/adr',
  assessment: 'bur/assessments',
  finding: 'bur/findings',
  'assessment-review': 'bur/assessment-reviews',
  archive: 'bur/archive',
} as const;

export type PuniRecordKind = keyof typeof recordDirectories;

/** From this rules version the records repository holds `nav/ideas`: what is kept for later. */
export const ideaRulesVersion = 14;

/** From this rules version a current idea holds a data block: the day it is due and its go conditions. */
export const ideaDataRulesVersion = 16;

/**
 * The sections every idea holds, in this order: what it is, why it waits, and the conditions under
 * which it is a go. `puni navigator idea add` starts a body with them and `records.idea` requires
 * each to say something.
 */
export const ideaSections = ['Idea', 'Why not now', 'When it is a go'] as const;

/** The rules version each kind of record is filed from. */
const kindRulesVersions: Readonly<Record<PuniRecordKind, number>> = {
  plan: 1,
  research: 1,
  idea: ideaRulesVersion,
  adr: 1,
  assessment: 1,
  finding: 1,
  'assessment-review': 1,
  archive: 1,
};

export function kindRulesVersion(kind: PuniRecordKind): number {
  return kindRulesVersions[kind];
}

export const recordKinds: readonly PuniRecordKind[] = [
  'plan',
  'research',
  'idea',
  'adr',
  'assessment',
  'finding',
  'assessment-review',
  'archive',
];

/** The kinds a records repository pinned at `rulesVersion` holds. */
export function recordKindsAt(rulesVersion: number): readonly PuniRecordKind[] {
  return recordKinds.filter((kind) => kindRulesVersions[kind] <= rulesVersion);
}

/** The rules version from which a planning run may file its records. */
export const planningRecordsRulesVersion = 6;

export const planningSettingsRulesVersion = 11;

/** One directory per workflow, each holding only `<name>.json` files. */
export const planningSettingsDirectory = 'nav/settings';

export const recordStatusRulesVersion = 7;

export const recordStatuses = [
  '010-draft',
  '020-confirmed',
  '030-in-progress',
  '040-completed',
] as const;

export type PuniRecordStatus = (typeof recordStatuses)[number];

export const firstStatuses: Readonly<Record<PuniRecordKind, PuniRecordStatus>> = {
  plan: '010-draft',
  research: '020-confirmed',
  /** An idea is kept for later: draft until the owner takes it up. */
  idea: '010-draft',
  adr: '020-confirmed',
  assessment: '040-completed',
  finding: '020-confirmed',
  'assessment-review': '020-confirmed',
  archive: '040-completed',
};

export function statusOfOutcome(outcome: string): PuniRecordStatus {
  return outcome === 'accepted' || outcome === 'concluded' ? '020-confirmed' : '010-draft';
}

export function isRecordStatus(text: string): text is PuniRecordStatus {
  return (recordStatuses as readonly string[]).includes(text);
}

export function statusDirectory(kind: PuniRecordKind, status: PuniRecordStatus): string {
  return `${recordDirectories[kind]}/${status}`;
}

export const recordPlaces: readonly string[] = [
  ...Object.values(recordDirectories),
  ...recordKinds.flatMap((kind) => recordStatuses.map((status) => statusDirectory(kind, status))),
];

export interface PuniRecordPlace {
  readonly kind: PuniRecordKind;
  /** Kept whatever the status, so a record that moves keeps every link to it. */
  readonly name: string;
  readonly status?: PuniRecordStatus;
}

export function recordPlaceOf(path: string): PuniRecordPlace | undefined {
  const directory = posix.dirname(path);
  for (const kind of recordKinds) {
    if (directory === recordDirectories[kind]) return { kind, name: path };
    const status = posix.basename(directory);
    if (isRecordStatus(status) && directory === statusDirectory(kind, status)) {
      return { kind, name: `${recordDirectories[kind]}/${posix.basename(path)}`, status };
    }
  }
  return undefined;
}

export function recordNameOf(path: string): string {
  return recordPlaceOf(path)?.name ?? path;
}
