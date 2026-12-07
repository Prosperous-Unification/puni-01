import type { PuniPlanDraft } from './plan-document';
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
  PuniPlanDraft['estimating']['pertWeights'],
  'optimistic' | 'realistic' | 'pessimistic'
>;

export function threeDays({ optimistic, realistic, pessimistic }: Days): string {
  return [optimistic, realistic, pessimistic].map(String).join('/');
}

function itemLine(
  entry: PuniPlanDraft['workItems'][number] | PuniPlanForm2Draft['workItems'][number],
): string {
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

function dispositionLine(entry: PuniPlanDraft['dispositions'][number]): string {
  const { ref, workItem } = entry.from;
  const what = workItem === undefined ? ref.path : `${workItem} of ${ref.path}`;
  const became = [entry.outcome, entry.items.join(', ')].join(' ').trim();
  return `${what}: ${became}. ${entry.reason}`;
}

function questionLine(entry: PuniPlanDraft['openQuestions'][number]): string {
  return `${entry.question} Decided by: ${entry.decider}.${namedTexts('Blocks', entry.blocks)}`;
}

export function planLines({ workItems, dispositions, openQuestions }: PuniPlanDraft) {
  return {
    work: workItems.map(itemLine),
    dispositions: dispositions.map(dispositionLine),
    questions: openQuestions.map(questionLine),
  };
}

function saidOf(
  name: string,
  said: readonly string[] | { readonly none: string } | undefined,
): string {
  if (said === undefined) return '';
  return 'none' in said ? ` ${name}: none, ${oneLine(said.none)}.` : namedTexts(name, said);
}

function form2ItemLine(entry: PuniPlanForm2Draft['workItems'][number]): string {
  const { tests, docs, touches, estimates } = entry;
  const sure = estimates.flatMap(({ step, confidence }) =>
    confidence === undefined ? [] : [`${step} ${confidence.toFixed(2)}`],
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

export function planForm2Lines({ workItems, dispositions }: PuniPlanForm2Draft) {
  return { work: workItems.map(form2ItemLine), dispositions: dispositions.map(dispositionLine) };
}
