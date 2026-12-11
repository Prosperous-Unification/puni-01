import { ideaSections } from '@puni-monorepo/shared-checkout';
import { type } from 'arktype';
import { ideaDataSchema, ideaDataV1Schema, type PuniIdeaData } from './idea-data';
import { readRecordData, recordDataSchemas } from './record-data';

const headingPattern = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/u;
const fencePattern = /^ {0,3}(`{3,}|~{3,})/u;
const commentPattern = /<!--[\s\S]*?-->/gu;
const invisiblePattern = /[\s\u200B-\u200D\u2060\uFEFF]/gu;

interface Heading {
  readonly line: number;
  readonly level: number;
  readonly title: string;
}

/** The headings outside fenced code, so a fenced template is no section. */
function listHeadings(lines: readonly string[]): readonly Heading[] {
  const headings: Heading[] = [];
  let fence: string | undefined;
  lines.forEach((line, index) => {
    const opening = fencePattern.exec(line)?.[1];
    if (opening !== undefined) {
      if (fence === undefined) fence = opening;
      else if (opening[0] === fence[0] && opening.length >= fence.length) fence = undefined;
      return;
    }
    const heading = fence === undefined ? headingPattern.exec(line) : null;
    if (heading?.[1] !== undefined && heading[2] !== undefined) {
      headings.push({ line: index, level: heading[1].length, title: heading[2] });
    }
  });
  return headings;
}

/** Whether `lines` hold any text a reader sees besides headings and comments. */
function saysSomething(lines: readonly string[]): boolean {
  return (
    lines
      .filter((line) => !headingPattern.test(line))
      .join('\n')
      .replace(commentPattern, '')
      .replace(invisiblePattern, '').length > 0
  );
}

/**
 * Each problem with an idea's body, as a phrase to follow the record's path; none when it holds
 * every one of {@link ideaSections}, in their order, each saying something.
 */
export function judgeIdeaBody(body: string): readonly string[] {
  const lines = body.split(/\r?\n/u);
  const headings = listHeadings(lines);
  const problems: string[] = [];
  let previous = -1;
  for (const section of ideaSections) {
    const at = headings.findIndex(({ level, title }) => level === 2 && title === section);
    const heading = headings[at];
    if (heading === undefined) {
      problems.push(`has no "## ${section}" section`);
      continue;
    }
    if (at < previous)
      problems.push(`has "## ${section}" out of order; the sections go ${ideaSections.join(', ')}`);
    previous = at;
    const next = headings.slice(at + 1).find(({ level }) => level === 2)?.line ?? lines.length;
    if (!saysSomething(lines.slice(heading.line + 1, next))) {
      problems.push(`has an empty "## ${section}" section`);
    }
  }
  return problems;
}

/** The data block of an idea's `body`, when it holds exactly one valid block. */
export function readIdeaData(body: string): PuniIdeaData | undefined {
  const reading = readRecordData('idea', body, recordDataSchemas);
  if (reading.kind !== 'document') return undefined;
  const current = ideaDataSchema(reading.document);
  if (!(current instanceof type.errors)) return current;
  const first = ideaDataV1Schema(reading.document);
  return first instanceof type.errors ? undefined : first;
}
