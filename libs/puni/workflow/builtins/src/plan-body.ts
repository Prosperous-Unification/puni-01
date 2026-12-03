import { formatPoints } from '@puni-monorepo/shared-points';
import type { PlanDocument, PlanDraft } from '@puni-monorepo/shared-records';
import { headingOf, list, named, openingOf, reviewsOf, traced } from './body-text';

type WorkItem = PlanDraft['workItems'][number];
type Days = Pick<
  PlanDraft['estimating']['pertWeights'],
  'optimistic' | 'realistic' | 'pessimistic'
>;

/** Three figures as one word. */
function threeOf({ optimistic, realistic, pessimistic }: Days): string {
  return [optimistic, realistic, pessimistic].map(String).join('/');
}

/** One work item, all of it. */
function itemOf(entry: WorkItem): string {
  const { number, name, type, notes, traces, evidence, delivery, dependsOn, priority } = entry;
  const kinds = [...(type === null ? [] : [type]), delivery];
  if (priority !== null) kinds.push(`priority ${String(priority)}`);
  const days = entry.estimates.map(
    ({ step, tokens, ...estimate }) =>
      `${step} ${threeOf(estimate)}${tokens === undefined ? '' : ` and ${String(tokens)} tokens`}`,
  );
  return [
    `${number} (${kinds.join(', ')}): ${name}${traced(traces)}${notes === '' ? '' : ` ${notes}`}`,
    named('Needs', dependsOn),
    named('Days', days),
    named('Evidence', evidence),
  ].join('');
}

/** The sections of `draft`. */
function sections(draft: PlanDraft): readonly string[] {
  const { method, pertWeights, rounding, depReach } = draft.estimating;
  return [
    list('Goal', [draft.goal]),
    list(
      'Steps',
      draft.steps.map(({ code, title }) => `${code}: ${title}`),
    ),
    list('Estimating', [
      `Method ${method}, weights ${threeOf(pertWeights)}, rounding ${rounding}, dependencies on the ${depReach}.`,
    ]),
    list('Work', draft.workItems.map(itemOf)),
    list(
      'What became of what it replaces',
      draft.dispositions.map(({ from: { ref, workItem }, outcome, items, reason }) => {
        const what = workItem === undefined ? ref.path : `${workItem} of ${ref.path}`;
        return `${what}: ${[outcome, items.join(', ')].join(' ').trim()}. ${reason}`;
      }),
    ),
    list(
      'Open questions',
      draft.openQuestions.map(
        ({ question, decider, blocks }) =>
          `${question} Decided by: ${decider}.${named('Blocks', blocks)}`,
      ),
    ),
  ];
}

/** The whole of `draft` as text, for its owner to review. */
export function renderPlanDraft(draft: PlanDraft): string {
  return `${[...headingOf(draft.record), ...sections(draft)].join('\n\n')}\n`;
}

/** The body of the record of `document`, before its data block: its points are a section of it. */
export function renderPlan(document: PlanDocument): string {
  const { plan: draft, stress, unchecked, derivedFrom } = document;
  return `${[
    ...openingOf('plan', draft?.record.title ?? derivedFrom.path, document),
    ...(draft === undefined ? [] : sections(draft)),
    list(
      'Replaced plans whose items nobody checked',
      unchecked.map(({ path }) => path),
    ),
    `## Stress test\n\n${stress === 'off' ? 'Off.' : formatPoints(stress.points)}`,
    reviewsOf(document),
  ].join('\n\n')}\n`;
}
