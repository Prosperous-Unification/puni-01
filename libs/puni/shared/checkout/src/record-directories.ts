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
