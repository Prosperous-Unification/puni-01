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
export type RecordKind = keyof typeof recordDirectories;

/** The record kinds, in schema order. */
export const recordKinds: readonly RecordKind[] = [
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

const planningKinds: readonly RecordKind[] = ['inspection', 'intent'];

/** The record kinds a repository pinned at the rules epoch `rules` may hold, in schema order. */
export function recordKindsAt(rules: number): readonly RecordKind[] {
  return rules >= planningKindsEpoch
    ? recordKinds
    : recordKinds.filter((kind) => !planningKinds.includes(kind));
}

/** The rules epoch from which a plan has a status, lies in its status's directory, and says who filed it and when. */
export const planStatusEpoch = 7;

/** The statuses of a plan, in the order it usually takes them; each names a directory of plans. */
export const planStatuses = ['draft', 'confirmed', 'in-progress', 'completed'] as const;

/** The status of a plan. */
export type PlanStatus = (typeof planStatuses)[number];

/** Whether `text` names a {@link PlanStatus}. */
export function isPlanStatus(text: string): text is PlanStatus {
  return (planStatuses as readonly string[]).includes(text);
}

/** The directory of the plans of `status`. */
export function planDirectory(status: PlanStatus): string {
  return `${recordDirectories.plan}/${status}`;
}

/** Every directory that holds record files: the kind directories, and those of the plan statuses. */
export const recordPlaces: readonly string[] = [
  ...Object.values(recordDirectories),
  ...planStatuses.map(planDirectory),
];

/** Where a record lies: its kind, the name other records know it by, and a plan's status directory. */
export interface RecordPlace {
  readonly kind: RecordKind;
  /**
   * The path of the record directly inside its kind directory. A plan keeps it whatever its
   * status, so a plan that moves keeps every link to it.
   */
  readonly name: string;
  readonly status?: PlanStatus;
}

/** The {@link RecordPlace} of the normal `path`, or `undefined` where no record lies there. */
export function placeRecord(path: string): RecordPlace | undefined {
  const directory = posix.dirname(path);
  const kind = recordKinds.find((candidate) => recordDirectories[candidate] === directory);
  if (kind !== undefined) return { kind, name: path };
  const status = planStatuses.find((candidate) => planDirectory(candidate) === directory);
  if (status === undefined) return undefined;
  return { kind: 'plan', name: `${recordDirectories.plan}/${posix.basename(path)}`, status };
}

/** The name of the record at `path`, as {@link placeRecord} gives it; any other path as it is. */
export function nameRecord(path: string): string {
  return placeRecord(path)?.name ?? path;
}
