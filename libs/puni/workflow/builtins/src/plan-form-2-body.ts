import { formatPoints, rankPoints, relationsOf } from '@puni-monorepo/shared-points';
import {
  namedTexts,
  oneLine,
  type PuniPlanForm2,
  type PuniPlanForm2Draft,
  planForm2Lines,
  threeDays,
} from '@puni-monorepo/shared-records';
import { listSection } from './body-text';

/** The design of a plan, for its owner to approve. */
function designSection({ design }: PuniPlanForm2Draft): string {
  const part = (heading: string, items: readonly string[]) =>
    listSection(heading, items).replace(/^## /u, '### ');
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
function tasksSection(plan: PuniPlanForm2Draft): string {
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
    listSection('Tasks', planForm2Lines(plan).work),
    listSection('How they are done', facts).replace(/^## /u, '### '),
  ].join('\n\n');
}

/**
 * The points of a plan, the most important first, each as `formatPoints` shows it, then how it was
 * scored before, oldest first, and what would reopen it.
 */
function pointsText(points: PuniPlanForm2['points']): string {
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

/**
 * `text` on one line, as a label in a Mermaid graph shows it: quotes, backticks and angle brackets
 * as Mermaid's entities, so no title can end the label or the fence it is in.
 */
const label = (text: string): string =>
  oneLine(text)
    .replaceAll('#', '#35;')
    .replaceAll('"', '#quot;')
    .replaceAll('`', '#96;')
    .replaceAll('<', '#lt;')
    .replaceAll('>', '#gt;')
    .replaceAll('|', '#124;');

/** The Mermaid id of the point `id`: its letters and digits alone. */
const nodeOf = (id: string): string => `p_${id.replaceAll(/[^A-Za-z0-9]/gu, '_')}`;

/**
 * The decision graph of a plan: a Mermaid graph of its points and the relations each holds to
 * another, and for each point what rests on it: the points relating to it, the design parts naming
 * it and the leaves tracing it. None when no point relates to another and no design part names one.
 */
function graphSection(
  plan: PuniPlanForm2Draft,
  points: PuniPlanForm2['points'],
): readonly string[] {
  const edges = points.flatMap((point) =>
    relationsOf(point).map((relation) => ({ from: point.id, ...relation })),
  );
  const parts = [...plan.design.requirements, ...plan.design.components];
  if (edges.length === 0 && !parts.some(({ points: named = [] }) => named.length > 0)) return [];
  const graph = [
    '```mermaid',
    'graph TD',
    ...points.map(({ id, title }) => `  ${nodeOf(id)}["${label(`${id}: ${title}`)}"]`),
    ...edges.map(({ from, kind, to, option, toOption }) => {
      const named = [option, toOption].filter((one) => one !== undefined).map(label);
      const text = named.length === 0 ? kind : `${kind} ${named.join(' / ')}`;
      return `  ${nodeOf(from)} -->|${text}| ${nodeOf(to)}`;
    }),
    '```',
  ].join('\n');
  const restsOn = points.map(({ id }) => {
    const related = edges
      .filter(({ to }) => to === id)
      .map(({ from, kind }) => `${from} (${kind})`);
    const design = parts
      .filter(({ points: named = [] }) => named.includes(id))
      .map((part) => part.id);
    const leaves = plan.workItems
      .filter(({ traces }) =>
        traces.some(({ kind, id: traced }) => kind === 'point' && traced === id),
      )
      .map(({ number }) => number);
    const said = (items: readonly string[]) => (items.length === 0 ? 'none' : items.join(', '));
    return `- ${id}: points ${said(related)}; design ${said(design)}; leaves ${said(leaves)}`;
  });
  return [
    `## Decision graph\n\nAn arrow goes from a point to the point it relates to. \`puni navigator plan impact\` shows all that changing one decision reaches.\n\n${graph}`,
    listSection('What rests on each point', restsOn).replace(/^## /u, '### '),
  ];
}

/** The body of the record of `document`, before its data block: every section, in the one order. */
export function renderPlanForm2(document: PuniPlanForm2): string {
  const { plan, points } = document;
  const reason = 'reason' in document ? `: ${oneLine(document.reason)}` : '.';
  const opening = `The plan ended \`${document.outcome}\`${reason}`;
  if (plan === undefined) return `# A plan without a draft\n\n${opening}\n`;
  const { brier, recommended } = document.calibration;
  return `${[
    `# ${oneLine(plan.record.title)}`,
    opening,
    listSection('Goal', [plan.goal]),
    `${listSection('Scope', plan.scope.includes)}\n\n${listSection('Leaves out', plan.scope.leavesOut).replace(/^## /u, '### ')}`,
    `## Points\n\nConfidence of the plan: ${document.confidence.toFixed(2)}. Recommendations the owner took: ${String(recommended.hits)} of ${String(recommended.of)}. Mean error of the forecasts: ${brier.score === null ? 'none' : brier.score.toFixed(2)}.\n\n${pointsText(points)}`,
    designSection(plan),
    ...graphSection(plan, points),
    tasksSection(plan),
    ...(document.replaces.length === 0
      ? []
      : [listSection('What came of what it replaces', planForm2Lines(plan).dispositions)]),
  ].join('\n\n')}\n`;
}
