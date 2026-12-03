import {
  type IntentDocument,
  namedTexts,
  oneLine,
  type PlanDocument,
} from '@puni-monorepo/shared-records';
import type { RecordValues } from './record-task';

/** The section `heading` listing `items`, or that there are none. */
export function list(heading: string, items: readonly string[]): string {
  const body = items.length === 0 ? 'None.' : items.map((text) => `- ${oneLine(text)}`).join('\n');
  return `## ${heading}\n\n${body}`;
}

/** The heading of a draft, and what it is filed under. */
export function headingOf({ title, summary, topics }: RecordValues): readonly string[] {
  return [`# ${oneLine(title)}`, `${oneLine(summary)} Topics: ${oneLine(topics)}.`];
}

/** How the record of `document`, a `kind`, begins: its heading, how it ended and who accepted it. */
export function openingOf(
  kind: 'intent' | 'plan',
  title: string,
  document: IntentDocument | PlanDocument,
): readonly string[] {
  const reason = 'reason' in document ? `: ${oneLine(document.reason)}` : '.';
  const opening = [`# ${oneLine(title)}`, `The ${kind} ended \`${document.outcome}\`${reason}`];
  if (document.outcome !== 'accepted') return opening;
  const { acceptance } = document;
  if (acceptance.kind === 'owner') return [...opening, 'Its owner accepted it.'];
  const { settings, irreversible } = acceptance;
  return [
    ...opening,
    `Its review was waived by ${settings.path} at ${settings.commit}.${namedTexts('Nobody looked at what cannot be undone', irreversible)}`,
  ];
}

/** What its owner made of each draft. */
export function reviewsOf({ reviews }: IntentDocument | PlanDocument): string {
  return list(
    'Reviews',
    reviews.map(
      ({ verdict, notes, at }) => `${at}: ${verdict}${notes === undefined ? '' : `: ${notes}`}`,
    ),
  );
}
