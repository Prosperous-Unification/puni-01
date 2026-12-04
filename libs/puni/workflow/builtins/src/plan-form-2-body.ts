import { formatPoints, rankPoints } from '@puni-monorepo/shared-points';
import {
  namedTexts,
  oneLine,
  type PlanForm2,
  type PlanForm2Draft,
  planForm2Lines,
  threeDays,
} from '@puni-monorepo/shared-records';
import { list } from './body-text';

/** The design of a plan, for its owner to approve. */
function designSection({ design }: PlanForm2Draft): string {
  const part = (heading: string, items: readonly string[]) =>
    list(heading, items).replace(/^## /u, '### ');
  return [
    `## Design\n\n${oneLine(design.overview)}`,
    part(
      'Requirements',
      design.requirements.map(
        ({ id, text, scenarios }) => `${id}: ${text}${namedTexts('Scenarios', scenarios)}`,
      ),
    ),
    part(
      'Components',
      design.components.map(
        ({ id, purpose, paths }) => `${id}: ${purpose}${namedTexts('Paths', paths)}`,
      ),
    ),
    part('Interfaces', design.interfaces),
    part('Risks', design.risks),
    part('Left out', design.leftOut),
  ].join('\n\n');
}

/** The tasks of a plan, and how they are estimated, reviewed and merged. */
function tasksSection(plan: PlanForm2Draft): string {
  const { estimating, steps, finalReview, mayMerge } = plan;
  const { method, pertWeights, rounding, depReach } = estimating;
  const facts = [
    ...steps.map(({ code, title }) => `Step ${code}: ${title}`),
    `Estimated by ${method}, weights ${threeDays(pertWeights)}, rounding ${rounding}, dependencies on the ${depReach}.`,
    finalReview === undefined
      ? 'Final review: no template named.'
      : `Final review: ${finalReview.id} at version ${finalReview.version}.`,
    mayMerge ? 'Its build may merge.' : 'Its owner merges.',
  ];
  return [
    list('Tasks', planForm2Lines(plan).work),
    list('How they are done', facts).replace(/^## /u, '### '),
  ].join('\n\n');
}

/**
 * The points of a plan, the most important first, each as `formatPoints` shows it, then how it was
 * scored before, oldest first, and what would reopen it.
 */
function pointsText(points: PlanForm2['points']): string {
  if (points.length === 0) return formatPoints(points);
  const byId = new Map(points.map((point) => [point.id, point]));
  return rankPoints(points)
    .flatMap(({ id }) => byId.get(id) ?? [])
    .map((point) => {
      const before = (point.history ?? []).map(
        ({ impact, forecast }) =>
          `- Scored before: impact ${String(impact)}; ${forecast
            .map(({ option, chance }) => `${option} ${chance.toFixed(2)}`)
            .join(', ')}`,
      );
      const reopen =
        point.reopenedBy === undefined ? [] : [`- Reopened by: ${oneLine(point.reopenedBy)}`];
      return [formatPoints([point]), ...before, ...reopen].join('\n');
    })
    .join('\n\n');
}

/** The body of the record of `document`, before its data block: every section, in the one order. */
export function renderPlanForm2(document: PlanForm2): string {
  const { plan, points } = document;
  const reason = 'reason' in document ? `: ${oneLine(document.reason)}` : '.';
  const opening = `The plan ended \`${document.outcome}\`${reason}`;
  if (plan === undefined) return `# A plan without a draft\n\n${opening}\n`;
  const { brier, recommended } = document.calibration;
  return `${[
    `# ${oneLine(plan.record.title)}`,
    opening,
    list('Goal', [plan.goal]),
    `${list('Scope', plan.scope.includes)}\n\n${list('Leaves out', plan.scope.leavesOut).replace(/^## /u, '### ')}`,
    `## Points\n\nConfidence of the plan: ${document.confidence.toFixed(2)}. Recommendations the owner took: ${String(recommended.hits)} of ${String(recommended.of)}. Mean error of the forecasts: ${brier.score === null ? 'none' : brier.score.toFixed(2)}.\n\n${pointsText(points)}`,
    designSection(plan),
    tasksSection(plan),
    ...(document.replaces.length === 0
      ? []
      : [list('What came of what it replaces', planForm2Lines(plan).dispositions)]),
  ].join('\n\n')}\n`;
}
