import type { InspectionDocument } from '@puni-monorepo/shared-records';

/** `text` on one line, so that nothing in it can open a heading or a code block. */
function line(text: string): string {
  return text.trim().split(/\s+/u).join(' ');
}

/** The section `heading` listing `items`, or that there are none. */
function list(heading: string, items: readonly string[]): string {
  const body = items.length === 0 ? 'None.' : items.map((text) => `- ${line(text)}`).join('\n');
  return `## ${heading}\n\n${body}`;
}

/** The text of the option `id` of `question`, or `id` itself when there is none. */
function optionText({ questions }: InspectionDocument, id: string): string {
  const option = questions.flatMap(({ options }) => options).find((known) => known.id === id);
  return option === undefined ? id : `${id}, ${option.text}`;
}

/** What each question of `document` ended with. */
function questionLines(document: InspectionDocument): readonly string[] {
  return document.questions.map(({ id, text, status, recommended, answer }) => {
    const given = document.answers.find((known) => known.id === answer);
    const choice =
      given?.other ??
      (given?.choice === undefined || given.choice === null
        ? undefined
        : optionText(document, given.choice));
    const ended =
      choice !== undefined
        ? `answered: ${choice}`
        : recommended === undefined
          ? 'no recommendation'
          : `recommended: ${optionText(document, recommended)}`;
    return `${id} (${status}): ${text} ${ended}`;
  });
}

/** The body of the record of `document`, titled `title`, before its data block. */
export function renderInspection(title: string, document: InspectionDocument): string {
  const { goal, direction, outcome, reason, facts, assumptions, notices } = document;
  return `${[
    `# ${line(title)}`,
    `The inspection ended \`${outcome}\`${reason === undefined ? '.' : `: ${line(reason)}`}`,
    list('Goal', [goal]),
    list('Direction', direction === '' ? [] : [direction]),
    list('Questions', questionLines(document)),
    list(
      'Assumptions',
      assumptions.map(
        ({ question, option, ifWrong, reopenedBy }) =>
          `${question}: ${optionText(document, option)} If wrong: ${ifWrong} Reopened by: ${reopenedBy}`,
      ),
    ),
    list(
      'Facts',
      facts.map(
        ({ id, statement, sources }) =>
          `${id}: ${statement} (${sources.map(({ kind, at }) => `${kind} ${at}`).join(', ')})`,
      ),
    ),
    list(
      'Notices',
      notices.map(({ kind, text }) => `${kind}: ${text}`),
    ),
  ].join('\n\n')}\n`;
}
