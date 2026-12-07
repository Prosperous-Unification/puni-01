import { oneLine } from '@puni-monorepo/shared-records';

/** The section `heading` listing `items`, or that there are none. */
export function listSection(heading: string, items: readonly string[]): string {
  const body = items.length === 0 ? 'None.' : items.map((text) => `- ${oneLine(text)}`).join('\n');
  return `## ${heading}\n\n${body}`;
}
