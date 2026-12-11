import { isRecord, PuniFileUnreadable, type PuniRecordKind } from '@puni-monorepo/shared-checkout';
import { describeCause } from '@puni-monorepo/shared-failures';
import type { PuniRecordDraft, PuniRecordsRequirements } from './contract';
import { PuniBodyFileMissing, PuniRecordBodyRefused } from './failures';
import { judgeIdeaBody } from './idea-body';
import { judgeReviewBody } from './review-markdown';
import { readRecordData, recordDataSchemas } from './record-data';
import { readRecordBody } from './record-text';

/** What is wrong with the body of a record of `kind` about to be filed, as a phrase after "body". */
export function judgeRecordBody(kind: PuniRecordKind, body: string): string | undefined {
  if (kind !== 'idea') return judgeReviewBody(kind, body);
  const reading = readRecordData(kind, body, recordDataSchemas);
  const problems = [
    ...judgeIdeaBody(body),
    ...(reading.kind === 'none' ? ['holds no puni-data block naming when it is due'] : []),
    ...(reading.kind === 'invalid' ? reading.problems : []),
  ];
  return problems.length === 0
    ? undefined
    : `${problems.join('; ')}; write each section, pass the body with --body-file, and name --asked, --due and --condition`;
}

/** The body a draft files: given, read from its file, or made of its sections; then its appendix. */
export function readBody(
  draft: PuniRecordDraft,
  title: string,
  fileSystem: PuniRecordsRequirements['fileSystem'],
): string {
  const { body, bodyFile, sections = [], appendix } = draft;
  const ending = appendix === undefined ? '' : `\n\n${appendix}\n`;
  if (body !== undefined) {
    if (bodyFile !== undefined) {
      throw new PuniRecordBodyRefused({ details: { problem: 'must have only one source' } });
    }
    return `${body.trimEnd()}${ending}`;
  }
  if (bodyFile === undefined) {
    return `${[`# ${title}`, ...sections.map((heading) => `## ${heading}`)].join('\n\n')}${ending}`;
  }
  if (fileSystem.stat(bodyFile, 'follow') === 'absent') {
    throw new PuniBodyFileMissing({ details: { path: bodyFile } });
  }
  try {
    const text = fileSystem.readText(bodyFile);
    return appendix === undefined ? text : `${text.trimEnd()}${ending}`;
  } catch (cause) {
    throw new PuniFileUnreadable({
      details: { path: bodyFile, reason: describeCause(cause) },
      cause,
    });
  }
}

export function isStructuredPlanDraft(text: string): boolean {
  const body = readRecordBody(text);
  if (body === undefined) return false;
  const held = readRecordData('plan', body, recordDataSchemas);
  return (
    held.kind === 'document' && isRecord(held.document) && held.document['outcome'] === 'draft'
  );
}
