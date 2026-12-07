import type { PuniPlanDocument } from './plan-document';
import type { PuniPlanForm2 } from './plan-form-2';
import { oneLine, planForm2Lines, planLines } from './plan-lines';

/** A plan of either form, or its work. */
type AnyPlan = PuniPlanDocument | PuniPlanForm2;
type AnyDraft = NonNullable<AnyPlan['plan']>;

/** The fields of a plan, its draft and its state whose texts are work items' numbers. */
const numberFields: ReadonlySet<string> = new Set([
  ...['number', 'numbers', 'workItem'],
  ...['dependsOn', 'items', 'blocks'],
]);

const numberPattern = /^\d+(?:\.\d+)*$/u;

/** `value` without each text in its {@link numberFields} that `isNumber` takes. */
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

/**
 * `value`, of a plan or its draft, without the numbers in its {@link numberFields}: one with four
 * parts looks like an address. Every other text stays as it is.
 */
export function withoutPlanNumbers(value: unknown): unknown {
  return blankNumbers(value, (text) => numberPattern.test(text));
}

/** The numbers `document` gives its work items, each under a parent it has, and those of the items it disposes of. */
function planNumbersOf({ plan }: AnyPlan): ReadonlySet<string> {
  const given = new Set((plan?.workItems ?? []).map(({ number }) => number));
  const isPlaced = (number: string): boolean => {
    const at = number.lastIndexOf('.');
    return given.has(number) && (at === -1 || isPlaced(number.slice(0, at)));
  };
  const disposed = (plan?.dispositions ?? []).flatMap(({ from }) => from.workItem ?? []);
  return new Set([...[...given].filter(isPlaced), ...disposed]);
}

/** Every line of the body of a plan with `draft` that can name work items. */
function listedLines(draft: AnyDraft): readonly string[] {
  return Object.values('design' in draft ? planForm2Lines(draft) : planLines(draft))
    .flat()
    .map((text) => `- ${oneLine(text)}`);
}

/**
 * `lines`, of a record or its body, without the numbers of the items of `document`: where the body
 * lists them, and where the data holds one as a whole text. Anywhere else the same digits stay.
 */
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
