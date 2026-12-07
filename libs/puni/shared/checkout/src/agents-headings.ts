import { rulesSectionTitle } from './rules-section';
import type { PuniRepositoryType } from './registry';
import recordsAgents from './templates/records-agents.md.tmpl' with { type: 'text' };
import stateAgents from './templates/state-agents.md.tmpl' with { type: 'text' };

/** A system-state `AGENTS.md` is its template, a blank line, then the creating checkout's rules section, which ends the file. */
export const agentsTemplates: Readonly<Record<PuniRepositoryType, string>> = {
  'system-state': stateAgents,
  'system-records': recordsAgents,
};

export interface PuniMarkdownHeading {
  readonly level: 1 | 2;
  readonly text: string;
  readonly line: number;
}

const atxHeading = /^ {0,3}(#{1,2})(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/u;

const setextUnderline = /^ {0,3}(=+|-+)[ \t]*$/u;

const notParagraph =
  /^(?:\s*$| {4}|\t| {0,3}(?:#|>|[-*+][ \t]|\d+[.)][ \t]|```|~~~|=+[ \t]*$|-+[ \t]*$))/u;

const fence = /^ {0,3}(`{3,}|~{3,})/u;

/** A fence left open is judged as text, so it cannot hide what follows it. */
function listFencedLines(lines: readonly string[]): ReadonlySet<number> {
  const fenced = new Set<number>();
  let opened: { readonly marker: string; readonly at: number } | undefined;
  lines.forEach((line, index) => {
    const marker = fence.exec(line)?.[1];
    if (marker === undefined) return;
    if (opened === undefined) {
      opened = { marker, at: index };
    } else if (marker[0] === opened.marker[0] && marker.length >= opened.marker.length) {
      for (let inside = opened.at; inside <= index; inside += 1) fenced.add(inside);
      opened = undefined;
    }
  });
  return fenced;
}

function countFrontMatterLines(lines: readonly string[]): number {
  if (lines[0]?.trimEnd() !== '---') return 0;
  const end = lines.findIndex((line, index) => index > 0 && line.trimEnd() === '---');
  return end < 0 ? 0 : end + 1;
}

export function readHeadings(text: string): PuniMarkdownHeading[] {
  const lines = text.split('\n');
  const fenced = listFencedLines(lines);
  const skipped = countFrontMatterLines(lines);
  const headings: PuniMarkdownHeading[] = [];
  lines.forEach((line, index) => {
    if (fenced.has(index) || index < skipped) return;
    const atx = atxHeading.exec(line);
    if (atx !== null) {
      headings.push({
        level: atx[1] === '#' ? 1 : 2,
        text: (atx[2] ?? '').trim(),
        line: index + 1,
      });
      return;
    }
    const underline = setextUnderline.exec(line)?.[1];
    const above = lines[index - 1];
    if (underline === undefined || above === undefined || fenced.has(index - 1)) return;
    if (index - 1 < skipped) return;
    if (notParagraph.test(above)) return;
    headings.push({ level: underline.startsWith('=') ? 1 : 2, text: above.trim(), line: index });
  });
  return headings;
}

function listSections(template: string): string[] {
  return readHeadings(template)
    .filter(({ level }) => level === 2)
    .map(({ text }) => text);
}

export const agentsSections: Readonly<Record<PuniRepositoryType, readonly string[]>> = {
  'system-state': [...listSections(stateAgents), rulesSectionTitle],
  'system-records': listSections(recordsAgents),
};
