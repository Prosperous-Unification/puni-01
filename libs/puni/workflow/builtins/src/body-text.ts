import type { IntentDocument, PlanDocument } from '@puni-monorepo/shared-records';
import type { RecordValues } from './record-task';

/** `text` on one line, so that nothing in it can open a heading or a code block. */
export function line(text: string): string {
  return text.trim().split(/\s+/u).join(' ');
}

/** The section `heading` listing `items`, or that there are none. */
export function list(heading: string, items: readonly string[]): string {
  const body = items.length === 0 ? 'None.' : items.map((text) => `- ${line(text)}`).join('\n');
  return `## ${heading}\n\n${body}`;
}

/** What `traces` name, in brackets; nothing when there are none. */
export function traced(
  traces: readonly { readonly kind: string; readonly id?: string | undefined }[],
): string {
  return traces.length === 0 ? '' : ` (${traces.map(({ kind, id }) => id ?? kind).join(', ')})`;
}

/** `name` and `texts` after it; nothing when there are none. */
export function named(name: string, texts: readonly string[]): string {
  return texts.length === 0 ? '' : ` ${name}: ${texts.join('; ')}.`;
}

/** The heading of a draft, and what it is filed under. */
export function headingOf({ title, summary, topics }: RecordValues): readonly string[] {
  return [`# ${line(title)}`, `${line(summary)} Topics: ${line(topics)}.`];
}

/** How the record of `document`, a `kind`, begins: its heading, how it ended and who accepted it. */
export function openingOf(
  kind: 'intent' | 'plan',
  title: string,
  document: IntentDocument | PlanDocument,
): readonly string[] {
  const reason = 'reason' in document ? `: ${line(document.reason)}` : '.';
  const opening = [`# ${line(title)}`, `The ${kind} ended \`${document.outcome}\`${reason}`];
  if (document.outcome !== 'accepted') return opening;
  const { acceptance } = document;
  if (acceptance.kind === 'owner') return [...opening, 'Its owner accepted it.'];
  const { settings, irreversible } = acceptance;
  return [
    ...opening,
    `Its review was waived by ${settings.path} at ${settings.commit}.${named('Nobody looked at what cannot be undone', irreversible)}`,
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
