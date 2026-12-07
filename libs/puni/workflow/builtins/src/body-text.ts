import { oneLine } from '@puni-monorepo/shared-records';

export function listSection(heading: string, items: readonly string[]): string {
  const body = items.length === 0 ? 'None.' : items.map((text) => `- ${oneLine(text)}`).join('\n');
  return `## ${heading}\n\n${body}`;
}
