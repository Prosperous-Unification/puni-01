import type { IntentDocument, IntentDraft } from '@puni-monorepo/shared-records';
import { line, list } from './body-text';

type Trace = IntentDraft['requirements'][number]['traces'][number];

/** What `traces` name, in brackets; nothing when there are none. */
function traced(traces: readonly Trace[]): string {
  return traces.length === 0 ? '' : ` (${traces.map(({ kind, id }) => id ?? kind).join(', ')})`;
}

/** `name` and `texts` after it; nothing when there are none. */
function named(name: string, texts: readonly string[]): string {
  return texts.length === 0 ? '' : ` ${name}: ${texts.join('; ')}.`;
}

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

/** The whole of `draft` as text, for its owner to review. */
export function renderIntentDraft(draft: IntentDraft): string {
  const { title, topics, summary } = draft.record;
  return `${[
    `# ${line(title)}`,
    `${line(summary)} Topics: ${line(topics)}.`,
    ...sections(draft),
  ].join('\n\n')}\n`;
}

/** Each question of the inspection, with its answer and whose that is. */
function basisLines({ basis }: IntentDocument): readonly string[] {
  return basis.map((entry) =>
    entry.by === 'nobody'
      ? `${entry.question}: ${entry.text} Not answered.`
      : `${entry.question}: ${entry.text} ${entry.by === 'owner' ? 'Answered' : 'Assumed'}: ${entry.answer}${entry.note === undefined ? '' : ` Note: ${entry.note}`}`,
  );
}

/** How `document` came to be in force; nothing when it is not. */
function accepted(document: IntentDocument): readonly string[] {
  if (document.outcome !== 'accepted') return [];
  const { acceptance } = document;
  if (acceptance.kind === 'owner') return ['Its owner accepted it.'];
  const { settings, irreversible } = acceptance;
  return [
    `Its review was waived by ${settings.path} at ${settings.commit}.${named('Nobody looked at what cannot be undone', irreversible)}`,
  ];
}

/** The body of the record of `document`, before its data block. */
export function renderIntent(document: IntentDocument): string {
  const { intent: draft, outcome, reviews } = document;
  const reason = 'reason' in document ? `: ${line(document.reason)}` : '.';
  return `${[
    `# ${line(draft?.record.title ?? document.goal)}`,
    `The intent ended \`${outcome}\`${reason}`,
    ...accepted(document),
    list('Goal', [document.goal]),
    list('Direction', document.direction === '' ? [] : [document.direction]),
    list('Answers', basisLines(document)),
    ...(draft === undefined ? [] : sections(draft)),
    list(
      'Reviews',
      reviews.map(
        ({ verdict, notes, at }) => `${at}: ${verdict}${notes === undefined ? '' : `: ${notes}`}`,
      ),
    ),
  ].join('\n\n')}\n`;
}
