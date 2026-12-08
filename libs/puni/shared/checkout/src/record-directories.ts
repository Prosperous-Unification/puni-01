import { posix } from 'node:path';

/** Lives with the checkout because a records checkout writes only inside these directories. */
export const recordDirectories = {
  plan: 'nav/plans',
  research: 'nav/research',
  adr: 'bur/adr',
  assessment: 'bur/assessments',
  finding: 'bur/findings',
  'assessment-review': 'bur/assessment-reviews',
  archive: 'bur/archive',
} as const;

export type PuniRecordKind = keyof typeof recordDirectories;

export const recordKinds: readonly PuniRecordKind[] = [
  'plan',
  'research',
  'adr',
  'assessment',
  'finding',
  'assessment-review',
  'archive',
];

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
