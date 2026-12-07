import { posix } from 'node:path';

/**
 * Each record kind and the directory, relative to the records repository root, that holds it. It
 * lives with the checkout because a records checkout writes only inside these directories; the
 * records schema is built on it.
 */
export const recordDirectories = {
  plan: 'nav/plans',
  research: 'nav/research',
  inspection: 'nav/inspections',
  intent: 'nav/intents',
  adr: 'bur/adr',
  assessment: 'bur/assessments',
  finding: 'bur/findings',
  'assessment-review': 'bur/assessment-reviews',
  archive: 'bur/archive',
} as const;

/** A record kind, the `kind` front-matter value. */
export type PuniRecordKind = keyof typeof recordDirectories;

/** The record kinds, in schema order. */
export const recordKinds: readonly PuniRecordKind[] = [
  'plan',
  'research',
  'inspection',
  'intent',
  'adr',
  'assessment',
  'finding',
  'assessment-review',
  'archive',
];

/** The rules epoch from which inspections and intents are records. */
export const planningKindsEpoch = 6;

const planningKinds: readonly PuniRecordKind[] = ['inspection', 'intent'];

/** The record kinds a repository pinned at the rules epoch `rules` may hold, in schema order. */
export function recordKindsAt(rules: number): readonly PuniRecordKind[] {
  return rules >= planningKindsEpoch
    ? recordKinds
    : recordKinds.filter((kind) => !planningKinds.includes(kind));
}

/** The rules epoch from which `nav/` also holds {@link planningSettingsDirectory}. */
export const planningSettingsEpoch = 11;

/**
 * The directory of the records repository that holds the settings files of the planning
 * workflows: in it one directory per workflow, each holding only `<name>.json` files.
 */
export const planningSettingsDirectory = 'nav/settings';

/** The rules epoch from which a record has a status, lies in its status's directory, and says who filed it and when. */
export const recordStatusEpoch = 7;

/**
 * The statuses of a record, the same for every kind, in the order it usually takes them, which their
 * numbers show; each names a directory inside its kind's. A draft is not in force, a confirmed record is, one
 * in progress is being acted on, and a completed one needs nothing more.
 */
export const recordStatuses = [
  '010-draft',
  '020-confirmed',
  '030-in-progress',
  '040-completed',
] as const;

/** The status of a record. */
export type PuniRecordStatus = (typeof recordStatuses)[number];

/**
 * The status a record of each kind has when it is filed and its filing says no other. Research, a
 * decision and a scored review hold once they are filed; a measurement and what is retired ask for nothing.
 */
export const firstStatuses: Readonly<Record<PuniRecordKind, PuniRecordStatus>> = {
  plan: '010-draft',
  research: '020-confirmed',
  inspection: '010-draft',
  intent: '010-draft',
  adr: '020-confirmed',
  assessment: '040-completed',
  finding: '020-confirmed',
  'assessment-review': '020-confirmed',
  archive: '040-completed',
};

/** The status a run files a record in: confirmed where its `outcome` put it in force, else a draft. */
export function statusOfOutcome(outcome: string): PuniRecordStatus {
  return outcome === 'accepted' || outcome === 'concluded' ? '020-confirmed' : '010-draft';
}

/** Whether `text` is a {@link PuniRecordStatus}. */
export function isRecordStatus(text: string): text is PuniRecordStatus {
  return (recordStatuses as readonly string[]).includes(text);
}

/** The directory of the records of `kind` that have `status`. */
export function statusDirectory(kind: PuniRecordKind, status: PuniRecordStatus): string {
  return `${recordDirectories[kind]}/${status}`;
}

/** Every directory that holds record files: the kind directories, and those of their statuses. */
export const recordPlaces: readonly string[] = [
  ...Object.values(recordDirectories),
  ...recordKinds.flatMap((kind) => recordStatuses.map((status) => statusDirectory(kind, status))),
];

/** Where a record lies: its kind, the name other records know it by, and its status's directory. */
export interface PuniRecordPlace {
  readonly kind: PuniRecordKind;
  /**
   * The path of the record directly inside its kind directory. A record keeps it whatever its
   * status, so one that moves keeps every link to it.
   */
  readonly name: string;
  readonly status?: PuniRecordStatus;
}

/** The {@link PuniRecordPlace} of the normal `path`, or `undefined` where no record lies there. */
export function placeRecord(path: string): PuniRecordPlace | undefined {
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

/** The name of the record at `path`, as {@link placeRecord} gives it; any other path as it is. */
export function nameRecord(path: string): string {
  return placeRecord(path)?.name ?? path;
}
