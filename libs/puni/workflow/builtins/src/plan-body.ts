import { formatPoints } from '@puni-monorepo/shared-points';
import {
  type PlanDocument,
  type PlanDraft,
  planLines,
  threeDays,
} from '@puni-monorepo/shared-records';
import { headingOf, list, openingOf, reviewsOf } from './body-text';

/** The sections of `draft`. */
function sections(draft: PlanDraft): readonly string[] {
  const { method, pertWeights, rounding, depReach } = draft.estimating;
  const { work, dispositions, questions } = planLines(draft);
  return [
    list('Goal', [draft.goal]),
    list(
      'Steps',
      draft.steps.map(({ code, title }) => `${code}: ${title}`),
    ),
    list('Estimating', [
      `Method ${method}, weights ${threeDays(pertWeights)}, rounding ${rounding}, dependencies on the ${depReach}.`,
    ]),
    list('Work', work),
    list('What became of what it replaces', dispositions),
    list('Open questions', questions),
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
