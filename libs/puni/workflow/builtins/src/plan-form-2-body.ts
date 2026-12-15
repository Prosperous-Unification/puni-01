import { formatPoints, percentText, rankedPoints, relationsOf } from '@puni-monorepo/shared-points';
import {
  namedTexts,
  oneLine,
  type PuniPlanAgreed,
  type PuniPlanForm2,
  type PuniPlanForm2Draft,
  planForm2Lines,
  threeDays,
} from '@puni-monorepo/shared-records';
import { listSection } from './body-text';

const subsection = (heading: string, items: readonly string[]): string =>
  listSection(heading, items).replace(/^## /u, '### ');

function designSection({ design }: PuniPlanForm2Draft): string {
  return [
    `## Design\n\n${oneLine(design.overview)}`,
    subsection(
      'Requirements',
      design.requirements.map(
        ({ id, text, scenarios }) => `${id}: ${text}${namedTexts('Scenarios', scenarios)}`,
      ),
    ),
    subsection(
      'Components',
      design.components.map(
        ({ id, purpose, paths }) => `${id}: ${purpose}${namedTexts('Paths', paths)}`,
      ),
    ),
    subsection('Interfaces', design.interfaces),
    subsection('Risks', design.risks),
    subsection('Left out', design.leftOut),
  ].join('\n\n');
}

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
    subsection('How they are done', facts),
  ].join('\n\n');
}

function shownLines(agreed: PuniPlanAgreed): readonly string[] {
  if (!('mockup' in agreed)) return [`The summary: ${agreed.summary}`];
  const { canvas, digest, files } = agreed.mockup;
  const where =
    canvas === undefined
      ? 'The mockup, a pretend session on no canvas'
      : `The mockup on the canvas ${canvas.artifact} at version ${canvas.version}, ${canvas.kit === undefined ? 'holding no kit' : `kit ${canvas.kit}`}`;
  return [
    `${where}, digest ${digest}.`,
    ...files.map(({ name, digest: held }) => `File ${name}: ${held}.`),
  ];
}

/**
 * What was agreed before the draft, and what the yes was given to. The choices are not repeated
 * here: they are the points, and who merges is said with how the tasks are done.
 */
function agreedSection(agreed: PuniPlanAgreed): string {
  const { understanding, assumed, learned, approval } = agreed;
  const { by, at, digest } = approval;
  return [
    `## What was agreed\n\n${oneLine(understanding)}`,
    subsection('Assumed', assumed),
    subsection('Learned', learned),
    subsection('Approved', [
      `By ${by.kind} ${by.id} at ${at}, digest ${digest}.`,
      ...shownLines(agreed),
    ]),
  ].join('\n\n');
}

/** The work of a plan made together, which says what can be tried after which leaf. */
type TriedPlan = NonNullable<Extract<PuniPlanForm2, { readonly schema: 'puni.plan/8' }>['plan']>;

function triesSection({ tries }: TriedPlan): string {
  return listSection(
    'What can be tried',
    tries.map(
      ({ after, shows, look, commands }) =>
        `After ${after}: ${look}${namedTexts('Shows', shows)}${namedTexts('Commands', commands)}`,
    ),
  );
}

function pointsText(points: PuniPlanForm2['points']): string {
  if (points.length === 0) return formatPoints(points);
  const byId = new Map(points.map((point) => [point.id, point]));
  return rankedPoints(points)
    .flatMap(({ id }) => byId.get(id) ?? [])
    .map((point) => {
      const before = (point.history ?? []).map(
        ({ impact, forecast }) =>
          `- Scored before: impact ${percentText(impact)}; ${forecast
            .map(({ option, chance }) => `${option} ${percentText(chance)}`)
            .join(', ')}`,
      );
      const reopen =
        point.reopenedBy === undefined ? [] : [`- Reopened by: ${oneLine(point.reopenedBy)}`];
      return [formatPoints([point]), ...before, ...reopen].join('\n');
    })
    .join('\n\n');
}

/** Mermaid entities for quotes, backticks and angle brackets, so no title can end the label or its fence. */
const label = (text: string): string =>
  oneLine(text)
    .replaceAll('#', '#35;')
    .replaceAll('"', '#quot;')
    .replaceAll('`', '#96;')
    .replaceAll('<', '#lt;')
    .replaceAll('>', '#gt;')
    .replaceAll('|', '#124;');

const nodeOf = (id: string): string => `p_${id.replaceAll(/[^A-Za-z0-9]/gu, '_')}`;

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
    subsection('What rests on each point', restsOn),
  ];
}

/**
 * The readable body of a draft or ended plan, including its points and work when present, and in a
 * plan made together what was agreed and what can be tried.
 */
export function renderPlanForm2(document: PuniPlanForm2): string {
  const { plan, points } = document;
  const reason = 'reason' in document ? `: ${oneLine(document.reason)}` : '.';
  const opening =
    document.outcome === 'draft'
      ? 'The plan is a draft.'
      : `The plan ended \`${document.outcome}\`${reason}`;
  if (plan === undefined) return `# A plan without a draft\n\n${opening}\n`;
  const { brier, recommended } = document.calibration;
  return `${[
    `# ${oneLine(plan.record.title)}`,
    opening,
    listSection('Goal', [plan.goal]),
    `${listSection('Scope', plan.scope.includes)}\n\n${subsection('Leaves out', plan.scope.leavesOut)}`,
    ...('agreed' in document ? [agreedSection(document.agreed)] : []),
    `## Points\n\nConfidence of the plan: ${percentText(document.confidence)}. Recommendations the owner took: ${String(recommended.hits)} of ${String(recommended.of)}. Mean error of the forecasts: ${brier.score === null ? 'none' : brier.score.toFixed(2)}.\n\n${pointsText(points)}`,
    designSection(plan),
    ...graphSection(plan, points),
    tasksSection(plan),
    ...(document.schema === 'puni.plan/8' && document.plan !== undefined
      ? [triesSection(document.plan)]
      : []),
    ...(document.replaces.length === 0
      ? []
      : [listSection('What came of what it replaces', planForm2Lines(plan).dispositions)]),
  ].join('\n\n')}\n`;
}
