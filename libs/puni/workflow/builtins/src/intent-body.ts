import type { Intent } from '@puni-monorepo/shared-intent';
import type { IntentDocument, IntentDraft } from '@puni-monorepo/shared-records';
import { headingOf, list, named, openingOf, reviewsOf, traced } from './body-text';
import { kept } from './closing';

/** Things with an id and a statement, a line each. */
function statements(entries: IntentDraft['constraints']): readonly string[] {
  return entries.map(({ id, statement, traces }) => `${id}: ${statement}${traced(traces)}`);
}

/** The sections of `draft`. */
function sections(draft: IntentDraft): readonly string[] {
  const { problem, outcome, requirements, nonGoals, constraints, design } = draft;
  return [
    list('Problem', [problem]),
    list('Outcome', [outcome]),
    list(
      'Requirements',
      requirements.map(
        ({ id, statement, priority, change, affects, scenarios, traces }) =>
          `${id} (${priority}, ${change}): ${statement}${traced(traces)}${named('Affects', affects)}${named(
            'Scenarios',
            scenarios.map(({ given, when, then }) => `given ${given}, when ${when}, then ${then}`),
          )}`,
      ),
    ),
    list('Non-goals', statements(nonGoals)),
    list('Constraints', statements(constraints)),
    list('Design', [design.overview]),
    list(
      'Components',
      design.components.map(
        ({ name, responsibility, change, paths }) =>
          `${name} (${change}): ${responsibility}${named('Paths', paths)}`,
      ),
    ),
    list(
      'Interfaces',
      design.interfaces.map(({ name, shape }) => `${name}: ${shape}`),
    ),
    list(
      'Decisions',
      design.decisions.map(
        ({ id, choice, because, rejected, reversible, traces }) =>
          `${id} (${reversible ? 'reversible' : 'cannot be undone'}): ${choice} Because: ${because}${traced(traces)}${named('Rejected', rejected)}`,
      ),
    ),
    list(
      'Risks',
      draft.risks.map(
        ({ risk, likelihood, impact, mitigation }) =>
          `${risk} Likelihood ${String(likelihood)}, impact ${String(impact)}. Mitigation: ${mitigation}`,
      ),
    ),
    list(
      'Assumptions',
      draft.assumptions.map(
        ({ statement, ifWrong, reopenedBy }) =>
          `${statement} If wrong: ${ifWrong} Reopened by: ${reopenedBy}`,
      ),
    ),
  ];
}

/** The plans `document` replaces, and the group of its inspection they are, where it groups plans. */
function replacesOf({ replaces }: IntentDocument, group: string | undefined): string {
  const of = group === undefined ? '' : ` of the group ${group}`;
  return list(
    'Plans it replaces',
    replaces.map(({ path }) => `${path}${of}`),
  );
}

/** The whole draft of `intent` as text, for its owner to review, with what it replaces. */
export function renderIntentDraft({ document, work }: Intent): string {
  const draft = kept(document.intent, 'draft');
  return `${[...headingOf(draft.record), replacesOf(document, work.group), ...sections(draft)].join(
    '\n\n',
  )}\n`;
}

/** Each question of the inspection, with its answer and whose that is. */
function basisLines({ basis }: IntentDocument): readonly string[] {
  return basis.map((entry) =>
    entry.by === 'nobody'
      ? `${entry.question}: ${entry.text} Not answered.`
      : `${entry.question}: ${entry.text} ${entry.by === 'owner' ? 'Answered' : 'Assumed'}: ${entry.answer}${entry.note === undefined ? '' : ` Note: ${entry.note}`}`,
  );
}

/** The body of the record of `intent`, before its data block. */
export function renderIntent({ document, work }: Intent): string {
  const { intent: draft } = document;
  return `${[
    ...openingOf('intent', draft?.record.title ?? document.goal, document),
    list('Goal', [document.goal]),
    list('Direction', document.direction === '' ? [] : [document.direction]),
    replacesOf(document, work.group),
    list('Answers', basisLines(document)),
    ...(draft === undefined ? [] : sections(draft)),
    reviewsOf(document),
  ].join('\n\n')}\n`;
}
