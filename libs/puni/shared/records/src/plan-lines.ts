import { percentText } from '@puni-monorepo/shared-points';
import type { PuniPlanForm2Draft } from './plan-form-2';

/** So that nothing in it can open a heading or a code block. */
export function oneLine(text: string): string {
  return text.trim().split(/\s+/u).join(' ');
}

export function namedTexts(name: string, texts: readonly string[]): string {
  return texts.length === 0 ? '' : ` ${name}: ${texts.join('; ')}.`;
}

export function tracedIds(
  traces: readonly { readonly kind: string; readonly id?: string | undefined }[],
): string {
  return traces.length === 0 ? '' : ` (${traces.map(({ kind, id }) => id ?? kind).join(', ')})`;
}

type Days = Pick<
  PuniPlanForm2Draft['estimating']['pertWeights'],
  'optimistic' | 'realistic' | 'pessimistic'
>;

export function threeDays({ optimistic, realistic, pessimistic }: Days): string {
  return [optimistic, realistic, pessimistic].map(String).join('/');
}

function itemLine(entry: PuniPlanForm2Draft['workItems'][number]): string {
  const { number, name, type, notes, traces, evidence, delivery, dependsOn, priority } = entry;
  const kinds = [...(type === null ? [] : [type]), delivery];
  if (priority !== null) kinds.push(`priority ${String(priority)}`);
  const days = entry.estimates.map(
    ({ step, tokens, ...estimate }) =>
      `${step} ${threeDays(estimate)}${tokens === undefined ? '' : ` and ${String(tokens)} tokens`}`,
  );
  return [
    `${number} (${kinds.join(', ')}): ${name}${tracedIds(traces)}${notes === '' ? '' : ` ${notes}`}`,
    namedTexts('Needs', dependsOn),
    namedTexts('Days', days),
    namedTexts('Evidence', evidence),
  ].join('');
}

function dispositionLine(entry: PuniPlanForm2Draft['dispositions'][number]): string {
  const { ref, workItem } = entry.from;
  const what = workItem === undefined ? ref.path : `${workItem} of ${ref.path}`;
  const became = [entry.outcome, entry.items.join(', ')].join(' ').trim();
  return `${what}: ${became}. ${entry.reason}`;
}

function saidOf(
  name: string,
  said: readonly string[] | { readonly none: string } | undefined,
): string {
  if (said === undefined) return '';
  return 'none' in said ? ` ${name}: none, ${oneLine(said.none)}.` : namedTexts(name, said);
}

/** How a plan's body shows a confidence: `share` as `puni.plan/6` showed one, from 0 to 1. */
export type PuniConfidenceText = 'percent' | 'share';

function form2ItemLine(
  entry: PuniPlanForm2Draft['workItems'][number],
  shown: PuniConfidenceText,
): string {
  const { tests, docs, touches, estimates } = entry;
  const sure = estimates.flatMap(({ step, confidence }) =>
    confidence === undefined
      ? []
      : [`${step} ${shown === 'share' ? confidence.toFixed(2) : percentText(confidence)}`],
  );
  return [
    itemLine(entry),
    namedTexts('Confidence', sure),
    namedTexts('Touches', touches),
    saidOf(
      'Tests',
      tests === undefined || 'none' in tests
        ? tests
        : tests.map(({ name, proves }) => `${name} proves ${proves}`),
    ),
    saidOf('Docs', docs),
    entry.result === undefined ? '' : ` Result: ${oneLine(entry.result)}.`,
  ].join('');
}

export function planForm2Lines(
  { workItems, dispositions }: PuniPlanForm2Draft,
  shown: PuniConfidenceText = 'percent',
) {
  return {
    work: workItems.map((entry) => form2ItemLine(entry, shown)),
    dispositions: dispositions.map(dispositionLine),
  };
}
