import { posix } from 'node:path';
import { countWords, leavesRoot } from '@puni-monorepo/shared-checkout';
import { isAuthor } from './record-author';
import type { PuniRecordFile } from './contract';
import { PuniRecordDirectoryInvalid } from './failures';
import { slugifyTitle } from './record-text';
import {
  isRecordStatus,
  isStatusMove,
  optionalRecordKeys,
  recordPlaceOf,
  statusRecordKeys,
  recordDirectories,
  recordKinds,
  recordNamePattern,
  recordSummaryWordBudget,
  recordTopicLimit,
  requiredRecordKeys,
  slugPattern,
  statusMovesFrom,
} from './records-schema';

export function isCalendarDate(text: string): boolean {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(text);
  if (parts?.[1] === undefined || parts[2] === undefined || parts[3] === undefined) return false;
  const [year, month, day] = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

export function groupDirectories(): ReadonlyMap<string, readonly string[]> {
  const groups = new Map<string, string[]>();
  for (const kind of recordKinds) {
    const directory = recordDirectories[kind];
    const [group, name] = directory.split('/');
    if (group === undefined || name === undefined) {
      throw new PuniRecordDirectoryInvalid({ details: { directory } });
    }
    groups.set(group, [...(groups.get(group) ?? []), name]);
  }
  return groups;
}

export type PuniRecordKey =
  keyof typeof requiredRecordKeys | keyof typeof statusRecordKeys | keyof typeof optionalRecordKeys;

export const recordKeyForms: Readonly<Record<PuniRecordKey, string>> = {
  ...requiredRecordKeys,
  ...statusRecordKeys,
  ...optionalRecordKeys,
};

export function isInstant(text: string): boolean {
  const parts = /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):[0-5]\d:[0-5]\dZ$/u.exec(text);
  return parts?.[1] !== undefined && isCalendarDate(parts[1]);
}

export function formatInstant(at: Date): string {
  return `${at.toISOString().slice(0, 19)}Z`;
}

export function isRecordKey(key: string): key is PuniRecordKey {
  return Object.hasOwn(recordKeyForms, key);
}

/** A value holding a line break is never valid: front matter holds one value per line. */
export function judgeRecordValue(
  file: Pick<PuniRecordFile, 'path' | 'kind'>,
  key: PuniRecordKey,
  value: string,
): string | undefined {
  if (/[\r\n]/u.test(value)) return 'is not on one line';
  switch (key) {
    case 'kind':
      return value === file.kind ? undefined : `is ${value}`;
    case 'title':
      return value === '' ? 'is empty' : undefined;
    case 'date': {
      const named = recordNamePattern.exec(posix.basename(file.path))?.[1];
      if (named === undefined) return isCalendarDate(value) ? undefined : `is ${value}`;
      return value === named ? undefined : `is ${value}`;
    }
    case 'status': {
      if (!isRecordStatus(value)) return `is ${value}`;
      const lies = recordPlaceOf(file.path)?.status;
      return lies === undefined || lies === value
        ? undefined
        : `is ${value}, and it lies in ${lies}`;
    }
    case 'prev-status':
      return value === 'none' || isRecordStatus(value) ? undefined : `is ${value}`;
    case 'created-at': {
      if (!isInstant(value)) return `is ${value}`;
      const named = recordNamePattern.exec(posix.basename(file.path))?.[1];
      return named === undefined || value.startsWith(named) ? undefined : `is ${value}`;
    }
    case 'status-changed-at':
    case 'updated-at':
      return isInstant(value) ? undefined : `is ${value}`;
    case 'status-changed-by':
    case 'created-by':
    case 'updated-by':
      return isAuthor(value) ? undefined : `is ${value}`;
    case 'commit':
      return /^[0-9a-f]{7,40}$/u.test(value) ? undefined : `is ${value}`;
    case 'topics': {
      const topics = value.split(',').map((topic) => topic.trim());
      if (topics.length > recordTopicLimit) return `has ${String(topics.length)} entries`;
      const invalid = topics.filter((topic) => !slugPattern.test(topic));
      if (invalid.length > 0) return `has invalid entries ${JSON.stringify(invalid)}`;
      const duplicates = topics.filter((topic, index) => topics.indexOf(topic) !== index);
      return duplicates.length > 0 ? `repeats ${duplicates.join(', ')}` : undefined;
    }
    case 'summary': {
      if (value === '') return 'is empty';
      const words = countWords(value);
      return words > recordSummaryWordBudget ? `has ${String(words)} words` : undefined;
    }
    case 'puni-doc-type':
      return undefined;
    case 'supersedes':
    case 'superseded-by': {
      const normal = posix.normalize(value);
      const escapes = leavesRoot(normal) || posix.isAbsolute(value);
      return value === '' || escapes ? `is ${JSON.stringify(value)}` : undefined;
    }
  }
}

export function judgeStatusFields(fields: ReadonlyMap<string, string>): readonly string[] {
  const of = (key: keyof typeof statusRecordKeys) => fields.get(key) ?? '';
  const problems: string[] = [];
  const [from, to] = [of('prev-status'), of('status')];
  if (to !== '' && from === to) problems.push('prev-status is the status it has now');
  else if (isRecordStatus(from) && isRecordStatus(to) && !isStatusMove(from, to)) {
    const allowed = statusMovesFrom(from).join(' or ');
    problems.push(
      `moved from ${from} to ${to}, which no record may; from ${from} it moves to ${allowed}`,
    );
  }
  const [created, changed, updated] = [of('created-at'), of('status-changed-at'), of('updated-at')];
  if (![created, changed, updated].every(isInstant)) return problems;
  if (changed < created) problems.push('status-changed-at is before created-at');
  if (updated < changed) problems.push('updated-at is before status-changed-at');
  return problems;
}

type FiledUnder = Readonly<Record<'title' | 'topics' | 'summary', string>>;

export function judgeRecordValues(
  kind: PuniRecordFile['kind'],
  values: FiledUnder,
): { readonly record: FiledUnder } | { readonly problems: readonly string[] } {
  const record = {
    title: values.title.trim(),
    topics: values.topics.trim(),
    summary: values.summary.trim(),
  };
  const problems = (['title', 'topics', 'summary'] as const).flatMap((key) => {
    const why = judgeRecordValue({ kind, path: '' }, key, record[key]);
    return why === undefined ? [] : [`the record's ${key} ${why}`];
  });
  if (record.title !== '' && slugifyTitle(record.title) === '') {
    problems.push("the record's title has no ASCII letter or digit");
  }
  return problems.length === 0 ? { record } : { problems };
}

export function describeSchema(): string {
  const required = Object.entries(requiredRecordKeys).map(([key, form]) => `${key}: ${form}`);
  const optional = Object.entries(optionalRecordKeys).map(([key, form]) => `${key}: ${form}`);
  return `required keys: ${required.join('; ')}; optional keys: ${optional.join('; ')}`;
}
