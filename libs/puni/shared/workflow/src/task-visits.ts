import type { LangGraphRunnableConfig } from '@langchain/langgraph';
import { isRecord } from '@puni-monorepo/shared-checkout';
import type { PuniTaskAttempt } from './contract';
import { PuniTaskVisitsSpent, PuniWorkflowDefective } from './failures';

/** The most times one run finishes the task between two of its visits blocks, which bounds a loop through it; rounds and retried attempts do not count. */
export type PuniTaskVisits = number;

export function isTaskVisits(value: unknown): value is PuniTaskVisits {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

export function visitsMetadata(visits: PuniTaskVisits | undefined): {
  readonly visits?: PuniTaskVisits;
} {
  if (visits !== undefined && !isTaskVisits(visits)) {
    throw new PuniWorkflowDefective({
      details: { reason: `visits must be a whole number from 1, not ${String(visits)}` },
    });
  }
  return visits === undefined ? {} : { visits };
}

export const visitGrantsKey = 'puni_visit_grants';

const spentPattern = /^the task (\S+) was finished \d+ times, the most its visits allow /u;

export function visitGrantsOf(
  attempts: Readonly<Record<string, readonly PuniTaskAttempt[]>>,
): Readonly<Record<string, number>> {
  const grants: Record<string, number> = {};
  for (const attempt of Object.values(attempts).flat()) {
    const task =
      attempt.outcome === 'blocked' ? spentPattern.exec(attempt.reason ?? '')?.[1] : undefined;
    if (task !== undefined) grants[task] = (grants[task] ?? 0) + 1;
  }
  return grants;
}

export function visitsMade(
  state: { readonly puniVisits?: Readonly<Record<string, number>> | undefined },
  config: LangGraphRunnableConfig,
  id: string,
  visits: PuniTaskVisits | undefined,
): number {
  const made = state.puniVisits?.[id] ?? 0;
  if (visits === undefined) return made;
  const grants: unknown = config.configurable?.[visitGrantsKey];
  const granted = isRecord(grants) && typeof grants[id] === 'number' ? grants[id] : 0;
  if (made >= visits * (1 + granted)) {
    throw new PuniTaskVisitsSpent({ details: { task: id, made, visits } });
  }
  return made;
}
