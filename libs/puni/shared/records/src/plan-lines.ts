import type { PlanDraft } from './plan-document';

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
  PlanDraft['estimating']['pertWeights'],
  'optimistic' | 'realistic' | 'pessimistic'
>;

/** Three figures as one word. */
export function threeDays({ optimistic, realistic, pessimistic }: Days): string {
  return [optimistic, realistic, pessimistic].map(String).join('/');
}

/** One work item, all of it. */
function itemLine(entry: PlanDraft['workItems'][number]): string {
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
function dispositionLine(entry: PlanDraft['dispositions'][number]): string {
  const { ref, workItem } = entry.from;
  const what = workItem === undefined ? ref.path : `${workItem} of ${ref.path}`;
  const became = [entry.outcome, entry.items.join(', ')].join(' ').trim();
  return `${what}: ${became}. ${entry.reason}`;
}

/** One open question. */
function questionLine(entry: PlanDraft['openQuestions'][number]): string {
  return `${entry.question} Decided by: ${entry.decider}.${namedTexts('Blocks', entry.blocks)}`;
}

/** What the body of a plan lists of `draft` with numbers of work items in it, by section. */
export function planLines({ workItems, dispositions, openQuestions }: PlanDraft) {
  return {
    work: workItems.map(itemLine),
    dispositions: dispositions.map(dispositionLine),
    questions: openQuestions.map(questionLine),
  };
}
