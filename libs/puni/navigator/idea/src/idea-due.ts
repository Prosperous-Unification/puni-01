import { parseFrontMatter, type PuniCheckoutFiles } from '@puni-monorepo/shared-checkout';
import {
  firstStatuses,
  type PuniRecordsCatalog,
  readIdeaData,
  readRecordBody,
  recordTopicsOf,
  recordPlaceOf,
} from '@puni-monorepo/shared-records';
import type { PuniDueIdea } from './contract';

/**
 * The ideas still waiting, in their first status and superseded by none, whose day is `on` or
 * before, or that name no day: earliest first, those naming none before all.
 */
export function listDueIdeas(
  recordsCatalog: PuniRecordsCatalog,
  files: PuniCheckoutFiles,
  on: string,
): readonly PuniDueIdea[] {
  const due: PuniDueIdea[] = [];
  for (const file of recordsCatalog.list(files)) {
    if (file.kind !== 'idea' || recordPlaceOf(file.path)?.status !== firstStatuses.idea) continue;
    const text = files.readText(file.path);
    const frontMatter = parseFrontMatter(text);
    if (!('fields' in frontMatter)) continue;
    const valueOf = (key: string) => frontMatter.fields.find((field) => field.key === key)?.value;
    if (valueOf('superseded-by') !== undefined) continue;
    const document = readIdeaData(readRecordBody(text) ?? '');
    if (document !== undefined && document.due > on) continue;
    due.push({
      path: file.path,
      title: valueOf('title') ?? '',
      topics: recordTopicsOf(valueOf('topics') ?? ''),
      asked: document !== undefined && 'asked' in document ? document.asked : null,
      due: document?.due ?? null,
      conditions: document?.conditions ?? [],
    });
  }
  return due.sort(
    (left, right) =>
      (left.due ?? '').localeCompare(right.due ?? '') || left.path.localeCompare(right.path),
  );
}
