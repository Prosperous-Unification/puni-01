import {
  docTypeKey,
  formatScalar,
  parseFrontMatter,
  type PuniRecordKind,
  type PuniRecordStatus,
} from '@puni-monorepo/shared-checkout';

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
export interface PuniRecordFields {
  readonly kind: PuniRecordKind;
  readonly title: string;
  readonly date: string;
  readonly commit: string;
  readonly topics: string;
  readonly summary: string;
  /** The paths of the records this one replaces, comma-separated, written after `summary`. */
  readonly supersedes?: string | undefined;
  /** What it holds from `recordStatusEpoch` in place of its date. */
  readonly stamps?: PuniRecordStatusFields | undefined;
  /** Whether values are written as YAML, as they are from `recordStatusEpoch`. */
  readonly isYaml?: boolean | undefined;
}

/** The status of a record and who filed and last changed it, when; `prev-status` is `none` at first. */
export interface PuniRecordStatusFields {
  readonly status: PuniRecordStatus;
  readonly 'prev-status': string;
  readonly 'status-changed-at': string;
  readonly 'status-changed-by': string;
  readonly 'created-at': string;
  readonly 'created-by': string;
  readonly 'updated-at': string;
  readonly 'updated-by': string;
}

/** The keys of {@link PuniRecordStatusFields} in the order a record writes them. */
export const statusFieldOrder = [
  'status',
  'prev-status',
  'status-changed-at',
  'status-changed-by',
  'created-at',
  'created-by',
  'updated-at',
  'updated-by',
] as const;

/** The {@link PuniRecordFields} of `draft`, each value as a record holds it. */
export function readRecordFields(draft: PuniRecordFields): PuniRecordFields {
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
    stamps: draft.stamps,
    isYaml: draft.isYaml,
  };
}

/** The keys of {@link PuniRecordFields} in the order a record writes and judges them. */
export const fieldOrder = ['kind', 'title', 'date', 'commit', 'topics', 'summary'] as const;

/**
 * The text of a record: its front matter between `---` lines, its document type `record` first,
 * then `fields`, a blank line, then `body`. A status and its stamps stand where the date would.
 */
export function formatRecord(fields: PuniRecordFields, body: string): string {
  const { stamps } = fields;
  // Before the status epoch nothing is quoted: an older reader takes quotes as part of the text.
  const write = (value: string) => (fields.isYaml === true ? formatScalar(value) : value);
  const lines = [
    `${docTypeKey}: record`,
    ...fieldOrder.flatMap((key) =>
      key === 'date' && stamps !== undefined
        ? statusFieldOrder.map((own) => `${own}: ${write(stamps[own])}`)
        : [`${key}: ${write(fields[key])}`],
    ),
  ];
  if (fields.supersedes !== undefined) lines.push(`supersedes: ${write(fields.supersedes)}`);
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

/** Who changed a record, and when. */
export interface PuniRecordChangeStamp {
  readonly at: string;
  readonly by: string;
}

/**
 * `text`, whose front matter parses, with each of `changes` in place of that key's value; a key it
 * does not hold is left out, and every other byte is kept.
 */
export function changeFields(text: string, changes: Readonly<Record<string, string>>): string {
  const { lines, end } = splitFrontMatter(text);
  return lines
    .map((line, index) => {
      const key = /^([A-Za-z][\w-]*):/u.exec(line)?.[1];
      const value = key === undefined || index >= end ? undefined : changes[key];
      if (key === undefined || value === undefined) return line;
      return `${key}: ${formatScalar(value)}${/\r?\n$/u.exec(line)?.[0] ?? ''}`;
    })
    .join('');
}
