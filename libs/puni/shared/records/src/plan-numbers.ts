import type { PlanDocument } from './plan-document';

/** The fields of a plan, its draft and its state whose texts are work items' numbers. */
const numberFields: ReadonlySet<string> = new Set([
  ...['number', 'numbers', 'workItem'],
  ...['dependsOn', 'items', 'blocks'],
]);

const numberPattern = /^\d+(?:\.\d+)*$/u;

/**
 * `value`, of a plan or its draft, without the numbers in its {@link numberFields}: one with four
 * parts looks like an address. Every other text stays as it is.
 */
export function withoutPlanNumbers(value: unknown, field = ''): unknown {
  if (typeof value === 'string') {
    return numberFields.has(field) && numberPattern.test(value) ? '' : value;
  }
  if (Array.isArray(value)) return value.map((entry) => withoutPlanNumbers(entry, field));
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, held]) => [key, withoutPlanNumbers(held, key)]),
  );
}

/** The numbers `document` gives its work items, each under a parent it has, and those of the items it disposes of. */
export function planNumbersOf({ plan }: PlanDocument): ReadonlySet<string> {
  const given = new Set((plan?.workItems ?? []).map(({ number }) => number));
  const isPlaced = (number: string): boolean => {
    const at = number.lastIndexOf('.');
    return given.has(number) && (at === -1 || isPlaced(number.slice(0, at)));
  };
  const disposed = (plan?.dispositions ?? []).flatMap(({ from }) => from.workItem ?? []);
  return new Set([...[...given].filter(isPlaced), ...disposed]);
}

/** `text` without those of `numbers` that stand in it as whole words. */
export function maskPlanNumbers(text: string, numbers: ReadonlySet<string>): string {
  return text.replaceAll(/(?<![\w.])\d+(?:\.\d+)+(?!\w|\.\d)/gu, (found) =>
    numbers.has(found) ? '' : found,
  );
}
