import { digestOfDraft } from '@puni-monorepo/shared-drafting';
import { judgeForm2Acceptance, mergeAuthorityOf } from '@puni-monorepo/shared-plan';
import { formatPoints, percentText, rankedPoints, relationsOf } from '@puni-monorepo/shared-points';
import {
  namedTexts,
  oneLine,
  type PuniPlanForm2,
  type PuniPlanningDocument,
  type PuniRunFiling,
  type PuniPlanForm2Draft,
  planForm2Lines,
  threeDays,
} from '@puni-monorepo/shared-records';
import { refusePlan } from './failures';
import { requireKept } from './closing';
import type { PuniPlanRunState } from './plan-run';
import { listSection } from './body-text';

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
    listSection('What rests on each point', restsOn).replace(/^## /u, '### '),
  ];
}

function mergeAuthoritySection(document: PuniPlanForm2): readonly string[] {
  if (document.schema !== 'puni.plan/9' || document.outcome !== 'accepted') return [];
  const { repository, branch } = document.deliveryTarget;
  const authority = mergeAuthorityOf(document);
  return [
    listSection('Merge authority', [
      repository + ' on ' + branch,
      'problem' in authority
        ? authority.problem
        : (authority.mayMerge ? 'PUNI may merge under ' : 'Owner retains merge under ') +
          authority.source,
    ]),
  ];
}

/** Renders the plan and its work, including the target and source of version-9 merge authority. */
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
    `${listSection('Scope', plan.scope.includes)}\n\n${listSection('Leaves out', plan.scope.leavesOut).replace(/^## /u, '### ')}`,
    `## Points\n\nConfidence of the plan: ${percentText(document.confidence)}. Recommendations the owner took: ${String(recommended.hits)} of ${String(recommended.of)}. Mean error of the forecasts: ${brier.score === null ? 'none' : brier.score.toFixed(2)}.\n\n${pointsText(points)}`,
    designSection(plan),
    ...graphSection(plan, points),
    tasksSection(plan),
    ...mergeAuthoritySection(document),
    ...(document.replaces.length === 0
      ? []
      : [listSection('What came of what it replaces', planForm2Lines(plan).dispositions)]),
  ].join('\n\n')}\n`;
}

/** Produces the filing after verifying version-9 acceptance against the planning run’s settings pin. */
export function filingOf(
  state: PuniPlanRunState,
  document: PuniPlanningDocument,
  at: string,
): PuniRunFiling {
  if (document.schema === 'puni.plan/9' && document.outcome === 'accepted') {
    const pin = requireKept(state.settings, 'settings');
    if (digestOfDraft(document.settings) !== digestOfDraft(pin))
      return refusePlan('the filed settings differ from the planning run’s pin');
    const problem = judgeForm2Acceptance(document);
    if (problem !== undefined) return refusePlan(problem);
  }
  const { title, topics, summary } = requireKept(state.proposal, 'draft').record;
  return {
    ...{ title, topics, summary, date: at.slice(0, 10), at },
    commit: requireKept(state.commit, 'commit').slice(0, 40),
    body: renderPlanForm2(document),
    document,
    predecessors: state.replaces ?? [],
    ...(state.carries === undefined ? {} : { completes: [state.carries] }),
  };
}
