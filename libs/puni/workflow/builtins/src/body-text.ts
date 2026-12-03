/** `text` on one line, so that nothing in it can open a heading or a code block. */
export function line(text: string): string {
  return text.trim().split(/\s+/u).join(' ');
}

/** The section `heading` listing `items`, or that there are none. */
export function list(heading: string, items: readonly string[]): string {
  const body = items.length === 0 ? 'None.' : items.map((text) => `- ${line(text)}`).join('\n');
  return `## ${heading}\n\n${body}`;
}
