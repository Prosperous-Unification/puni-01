import type { PuniPlanDocument } from './plan-document';
import type { PuniPlanForm2 } from './plan-form-2';
import { oneLine, planForm2Lines, planLines } from './plan-lines';

type AnyPlan = PuniPlanDocument | PuniPlanForm2;
type AnyDraft = NonNullable<AnyPlan['plan']>;

const numberFields: ReadonlySet<string> = new Set([
  ...['number', 'numbers', 'workItem'],
  ...['dependsOn', 'items', 'blocks'],
]);

const numberPattern = /^\d+(?:\.\d+)*$/u;

function blankNumbers<Value>(value: Value, isNumber: (text: string) => boolean): Value;
function blankNumbers(value: unknown, isNumber: (text: string) => boolean): unknown {
  const blank = (held: unknown, field: string): unknown => {
    if (typeof held === 'string') return numberFields.has(field) && isNumber(held) ? '' : held;
    if (Array.isArray(held)) return held.map((entry) => blank(entry, field));
    if (typeof held !== 'object' || held === null) return held;
    return Object.fromEntries(Object.entries(held).map(([key, entry]) => [key, blank(entry, key)]));
  };
  return blank(value, '');
}

/** A number with four parts looks like an address. */
export function withoutPlanNumbers(value: unknown): unknown {
  return blankNumbers(value, (text) => numberPattern.test(text));
}

function planNumbersOf({ plan }: AnyPlan): ReadonlySet<string> {
  const given = new Set((plan?.workItems ?? []).map(({ number }) => number));
  const isPlaced = (number: string): boolean => {
    const at = number.lastIndexOf('.');
    return given.has(number) && (at === -1 || isPlaced(number.slice(0, at)));
  };
  const disposed = (plan?.dispositions ?? []).flatMap(({ from }) => from.workItem ?? []);
  return new Set([...[...given].filter(isPlaced), ...disposed]);
}

function listedLines(draft: AnyDraft): readonly string[] {
  return Object.values('design' in draft ? planForm2Lines(draft) : planLines(draft))
    .flat()
    .map((text) => `- ${oneLine(text)}`);
}

export function maskPlanNumbers(lines: readonly string[], document: AnyPlan): readonly string[] {
  const { plan } = document;
  if (plan === undefined) return lines;
  const numbers = planNumbersOf(document);
  const bare = listedLines(blankNumbers(plan, (text) => numbers.has(text)));
  const masked = new Map(listedLines(plan).map((line, index) => [line, bare[index] ?? line]));
  let isData = false;
  return lines.map((line) => {
    if (line.startsWith('```')) isData = line === '```json puni-data';
    return isData
      ? line.replaceAll(/"(\d+(?:\.\d+)+)"/gu, (found, number: string) =>
          numbers.has(number) ? '""' : found,
        )
      : (masked.get(line) ?? line);
  });
}
