export const rulesSectionTitle = 'Rules';

const rulesHeading = new RegExp(`^## ${rulesSectionTitle}[ \\t]*$`, 'mu');

export function readRulesSection(text: string): string | undefined {
  const span = findRulesSection(text);
  return span === undefined ? undefined : text.slice(span.start, span.end);
}

export function replaceRulesSection(text: string, section: string): string | undefined {
  const span = findRulesSection(text);
  if (span === undefined) return undefined;
  const after = text.slice(span.end);
  const body = section.replace(/\s+$/u, '');
  return `${text.slice(0, span.start)}${body}${after === '' ? '\n' : `\n\n${after}`}`;
}

function findRulesSection(text: string): { start: number; end: number } | undefined {
  const heading = rulesHeading.exec(text);
  if (heading === null) return undefined;
  const rest = text.slice(heading.index + heading[0].length);
  const next = /^## /mu.exec(rest);
  return {
    start: heading.index,
    end: heading.index + heading[0].length + (next?.index ?? rest.length),
  };
}
