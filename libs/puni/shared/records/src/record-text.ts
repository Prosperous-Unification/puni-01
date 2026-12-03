import { docTypeKey, parseFrontMatter, type RecordKind } from '@puni-monorepo/shared-checkout';

/**
 * The file-name slug of a record titled `title`: lower-cased, every run of anything but ASCII
 * letters and digits turned into one hyphen, hyphens trimmed from both ends. A title with no
 * such letter or digit gives the empty slug.
 */
export function slugifyTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-|-$/gu, '');
}

/** The paths a comma-separated `supersedes` names, each trimmed. */
export function listSuperseded(value: string): string[] {
  return value.split(',').map((path) => path.trim());
}

/** The front matter of a new record, in the order the records schema lists its keys. */
export interface RecordFields {
  readonly kind: RecordKind;
  readonly title: string;
  readonly date: string;
  readonly commit: string;
  readonly topics: string;
  readonly summary: string;
  /** The paths of the records this one replaces, comma-separated, written after `summary`. */
  readonly supersedes?: string | undefined;
}

/** The {@link RecordFields} of `draft`, each value as a record holds it. */
export function readRecordFields(draft: RecordFields): RecordFields {
  return {
    kind: draft.kind,
    title: draft.title.trim(),
    date: draft.date,
    commit: draft.commit.trim(),
    topics: draft.topics
      .split(',')
      .map((topic) => topic.trim())
      .join(', '),
    summary: draft.summary.trim(),
    supersedes:
      draft.supersedes === undefined ? undefined : listSuperseded(draft.supersedes).join(', '),
  };
}

/** The keys of {@link RecordFields} in the order a record writes and judges them. */
export const fieldOrder = ['kind', 'title', 'date', 'commit', 'topics', 'summary'] as const;

/**
 * The text of a record: its front matter between `---` lines, its document type `record` first,
 * then `fields`, a blank line, then `body`.
 */
export function formatRecord(fields: RecordFields, body: string): string {
  const lines = [`${docTypeKey}: record`, ...fieldOrder.map((key) => `${key}: ${fields[key]}`)];
  if (fields.supersedes !== undefined) lines.push(`supersedes: ${fields.supersedes}`);
  const ending = body.endsWith('\n') ? '' : '\n';
  return ['---', ...lines, '---', '', `${body}${ending}`].join('\n');
}

/** The lines of `text`, each with its ending, and the index of the one closing its front matter. */
function splitFrontMatter(text: string): { readonly lines: string[]; readonly end: number } {
  const lines = text.split(/(?<=\n)/u);
  const end = lines.findIndex((line, index) => index > 0 && line.replace(/\r?\n$/u, '') === '---');
  return { lines, end };
}

/** Everything after the front matter of `text`, or `undefined` when that does not parse. */
export function readRecordBody(text: string): string | undefined {
  if ('problem' in parseFrontMatter(text)) return undefined;
  const { lines, end } = splitFrontMatter(text);
  return lines.slice(end + 1).join('');
}

/**
 * `text`, a record whose front matter parses, with `superseded-by: <path>` as the last line of its
 * front matter; every other byte is kept.
 */
export function addSupersededBy(text: string, path: string): string {
  const { lines, end } = splitFrontMatter(text);
  const ending = /\r\n$/u.test(lines[0] ?? '') ? '\r\n' : '\n';
  return [...lines.slice(0, end), `superseded-by: ${path}${ending}`, ...lines.slice(end)].join('');
}
