import {
  docTypeKey,
  formatScalar,
  parseFrontMatter,
  type PuniRecordKind,
  type PuniRecordStatus,
} from '@puni-monorepo/shared-checkout';

/** A title with no ASCII letter or digit gives the empty slug. */
export function slugifyTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-|-$/gu, '');
}

export function listSuperseded(value: string): string[] {
  return value.split(',').map((path) => path.trim());
}

export interface PuniRecordFields {
  readonly kind: PuniRecordKind;
  readonly title: string;
  readonly date: string;
  readonly commit: string;
  readonly topics: string;
  readonly summary: string;
  readonly supersedes?: string | undefined;
  readonly stamps?: PuniRecordStatusFields | undefined;
  readonly isYaml?: boolean | undefined;
}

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

export const fieldOrder = ['kind', 'title', 'date', 'commit', 'topics', 'summary'] as const;

/** A status and its stamps stand where the date would. */
export function formatRecord(fields: PuniRecordFields, body: string): string {
  const { stamps } = fields;
  // Before the rules version that added statuses nothing is quoted: an older reader takes quotes as part of the text.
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

function splitFrontMatter(text: string): { readonly lines: string[]; readonly end: number } {
  const lines = text.split(/(?<=\n)/u);
  const end = lines.findIndex((line, index) => index > 0 && line.replace(/\r?\n$/u, '') === '---');
  return { lines, end };
}

export function readRecordBody(text: string): string | undefined {
  if ('problem' in parseFrontMatter(text)) return undefined;
  const { lines, end } = splitFrontMatter(text);
  return lines.slice(end + 1).join('');
}

export function withSupersededBy(text: string, path: string): string {
  const { lines, end } = splitFrontMatter(text);
  const ending = /\r\n$/u.test(lines[0] ?? '') ? '\r\n' : '\n';
  return [...lines.slice(0, end), `superseded-by: ${path}${ending}`, ...lines.slice(end)].join('');
}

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

export function statusIn(text: string, key: 'status' | 'prev-status' = 'status'): string {
  const frontMatter = parseFrontMatter(text);
  const fields = 'fields' in frontMatter ? frontMatter.fields : [];
  return fields.find((field) => field.key === key)?.value ?? '';
}
