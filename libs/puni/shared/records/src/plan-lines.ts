import type { PuniPlanDraft } from './plan-document';
import type { PuniPlanForm2Draft } from './plan-form-2';

/** `text` on one line, so that nothing in it can open a heading or a code block. */
export function oneLine(text: string): string {
  return text.trim().split(/\s+/u).join(' ');
}

/** `name` and `texts` after it; nothing when there are none. */
export function namedTexts(name: string, texts: readonly string[]): string {
  return texts.length === 0 ? '' : ` ${name}: ${texts.join('; ')}.`;
}

/** What `traces` name, in brackets; nothing when there are none. */
export function tracedIds(
  traces: readonly { readonly kind: string; readonly id?: string | undefined }[],
): string {
  return traces.length === 0 ? '' : ` (${traces.map(({ kind, id }) => id ?? kind).join(', ')})`;
}

type Days = Pick<
  PuniPlanDraft['estimating']['pertWeights'],
  'optimistic' | 'realistic' | 'pessimistic'
>;

/** Three figures as one word. */
export function threeDays({ optimistic, realistic, pessimistic }: Days): string {
  return [optimistic, realistic, pessimistic].map(String).join('/');
}

/** One work item, all of it. */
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

/** What became of one thing the plan replaces. */
function dispositionLine(entry: PuniPlanDraft['dispositions'][number]): string {
  const { ref, workItem } = entry.from;
  const what = workItem === undefined ? ref.path : `${workItem} of ${ref.path}`;
  const became = [entry.outcome, entry.items.join(', ')].join(' ').trim();
  return `${what}: ${became}. ${entry.reason}`;
}

/** One open question. */
function questionLine(entry: PuniPlanDraft['openQuestions'][number]): string {
  return `${entry.question} Decided by: ${entry.decider}.${namedTexts('Blocks', entry.blocks)}`;
}

/** What the body of a plan lists of `draft` with numbers of work items in it, by section. */
export function planLines({ workItems, dispositions, openQuestions }: PuniPlanDraft) {
  return {
    work: workItems.map(itemLine),
    dispositions: dispositions.map(dispositionLine),
    questions: openQuestions.map(questionLine),
  };
}

/** What a leaf names, or why it names nothing. */
function saidOf(
  name: string,
  said: readonly string[] | { readonly none: string } | undefined,
): string {
  if (said === undefined) return '';
  return 'none' in said ? ` ${name}: none, ${oneLine(said.none)}.` : namedTexts(name, said);
}

/** One work item of a plan of form 2, all of it. */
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

/** What the body of a plan of form 2 lists with numbers of work items in it, by section. */
export function planForm2Lines({ workItems, dispositions }: PuniPlanForm2Draft) {
  return { work: workItems.map(form2ItemLine), dispositions: dispositions.map(dispositionLine) };
}
