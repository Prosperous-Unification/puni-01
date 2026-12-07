import {
  type PuniIntentDocument,
  namedTexts,
  oneLine,
  type PuniPlanDocument,
} from '@puni-monorepo/shared-records';
import type { PuniRecordTaskValues } from './record-task';

export function listSection(heading: string, items: readonly string[]): string {
  const body = items.length === 0 ? 'None.' : items.map((text) => `- ${oneLine(text)}`).join('\n');
  return `## ${heading}\n\n${body}`;
}

export function headingOf({ title, summary, topics }: PuniRecordTaskValues): readonly string[] {
  return [`# ${oneLine(title)}`, `${oneLine(summary)} Topics: ${oneLine(topics)}.`];
}

export function openingOf(
  kind: 'intent' | 'plan',
  title: string,
  document: PuniIntentDocument | PuniPlanDocument,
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

export function reviewsOf({ reviews }: PuniIntentDocument | PuniPlanDocument): string {
  return listSection(
    'Reviews',
    reviews.map(
      ({ verdict, notes, at }) => `${at}: ${verdict}${notes === undefined ? '' : `: ${notes}`}`,
    ),
  );
}
