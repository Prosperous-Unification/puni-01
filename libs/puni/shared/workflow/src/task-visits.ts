import { PuniTaskVisitsSpent } from './failures';

/** The most times one run finishes the task, which bounds a loop through it; rounds and retried attempts do not count. */
export type PuniTaskVisits = number;

export function isTaskVisits(value: unknown): value is PuniTaskVisits {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

export function visitsMetadata(visits: PuniTaskVisits | undefined): {
  readonly visits?: PuniTaskVisits;
} {
  if (visits !== undefined && !isTaskVisits(visits)) {
    throw new Error(`visits must be a whole number from 1, not ${String(visits)}`);
  }
  return visits === undefined ? {} : { visits };
}

export function visitsMade(
  state: { readonly puniVisits?: Readonly<Record<string, number>> | undefined },
  id: string,
  visits: PuniTaskVisits | undefined,
): number {
  const made = state.puniVisits?.[id] ?? 0;
  if (visits !== undefined && made >= visits) {
    throw new PuniTaskVisitsSpent({ details: { task: id, visits } });
  }
  return made;
}
