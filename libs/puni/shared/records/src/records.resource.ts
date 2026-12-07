import { join, posix } from 'node:path';
import {
  type PuniCheckoutFiles,
  PuniFileUnreadable,
  leavesRoot,
  nameRecord,
  parseFrontMatter,
  statusDirectory,
  placeRecord,
  planningKindsEpoch,
  recordDirectories,
  recordKindsAt,
  recordPlaces,
  repositoryScope,
} from '@puni-monorepo/shared-checkout';
import { describeCause } from '@puni-monorepo/shared-failures';
import type {
  PuniRecordDraft,
  PuniRecordFile,
  PuniRecordsCatalog,
  PuniRecordsRequirements,
} from './contract';
import {
  PuniBodyFileMissing,
  PuniRecordStatusRefused,
  PuniRecordBodyRefused,
  PuniRecordExists,
  PuniRecordTitleUnsluggable,
  PuniRecordValueRefused,
  PuniSupersededRecordRefused,
} from './failures';
import {
  addSupersededBy,
  changeFields,
  fieldOrder,
  formatRecord,
  listSuperseded,
  type PuniRecordStatusFields,
  statusFieldOrder,
  readRecordFields,
  type PuniRecordFields,
  slugifyTitle,
} from './record-text';
import {
  firstStatuses,
  hasStatus,
  isRecordStatus,
  recordStatuses,
  supersedesListEpoch,
} from './records-schema';
import { formatInstant, isCalendarDate, judgeRecordValue, recordKeyForms } from './record-values';
import { judgeReviewBody } from './review-markdown';

/**
 * The body of `draft`: inline Markdown, its body file's text, or `# <title>` and an empty
 * `## <heading>` section for each of its `sections`.
 *
 * @throws PuniRecordBodyRefused when both body sources are supplied.
 * @throws PuniBodyFileMissing when the body file names nothing.
 * @throws PuniFileUnreadable when it exists but cannot be read.
 */
function readBody(
  draft: PuniRecordDraft,
  title: string,
  fileSystem: PuniRecordsRequirements['fileSystem'],
): string {
  const { body, bodyFile, sections = [] } = draft;
  if (body !== undefined) {
    if (bodyFile !== undefined) {
      throw new PuniRecordBodyRefused({ details: { problem: 'must have only one source' } });
    }
    return body;
  }
  if (bodyFile === undefined) {
    return [`# ${title}`, ...sections.map((heading) => `## ${heading}`)].join('\n\n');
  }
  if (fileSystem.stat(bodyFile, 'follow') === 'absent') {
    throw new PuniBodyFileMissing({ details: { path: bodyFile } });
  }
  try {
    return fileSystem.readText(bodyFile);
  } catch (cause) {
    throw new PuniFileUnreadable({
      details: { path: bodyFile, reason: describeCause(cause) },
      cause,
    });
  }
}

/** The record files of `files`, by path or by name, as {@link PuniRecordsCatalog.locate} says. */
function locate(files: PuniCheckoutFiles, path: string): PuniRecordFile | undefined {
  return locateAll(files, path)[0];
}

/** Every file of `files` that holds the record `path` names: the path itself first, if it is one. */
function locateAll(files: PuniCheckoutFiles, path: string): readonly PuniRecordFile[] {
  const normal = posix.normalize(path);
  if (leavesRoot(normal) || posix.isAbsolute(normal)) return [];
  const name = placeRecord(normal)?.name;
  if (name === undefined) return [];
  const base = posix.basename(name);
  return [...new Set([normal, ...recordPlaces.map((place) => `${place}/${base}`)])]
    .filter((candidate) => placeRecord(candidate)?.name === name)
    .filter((candidate) => files.describe(candidate) === 'file')
    .map((candidate) => ({
      path: candidate,
      kind: placeRecord(candidate)?.kind ?? 'plan',
      name,
    }));
}

/** The status the front matter of `text` says, or `''` when it says none. */
function statusIn(text: string, key: 'status' | 'prev-status' = 'status'): string {
  const frontMatter = parseFrontMatter(text);
  const fields = 'fields' in frontMatter ? frontMatter.fields : [];
  return fields.find((field) => field.key === key)?.value ?? '';
}

/** A record to be superseded: its path, its text as it was read, and that text with its backlink. */
interface Superseding {
  readonly path: string;
  readonly read: string;
  readonly text: string;
}

/**
 * The record `path` names with `superseded-by: <by>` added, after judging that it is
 * a record file directly inside a directory of records, of the kind of `draft` from
 * {@link supersedesListEpoch}, that its front matter parses and that it is not already superseded,
 * but by `by` itself when `isHalfFiled`: then there is nothing to add.
 *
 * @throws PuniRecordValueRefused when `path` is empty, absolute or leaves the repository.
 * @throws PuniSupersededRecordRefused naming the first problem otherwise.
 */
function supersede(
  files: PuniCheckoutFiles,
  path: string,
  by: string,
  draft: PuniRecordDraft,
  isHalfFiled: boolean,
  now: Date,
): Superseding | undefined {
  const problem = judgeRecordValue({ path, kind: 'plan' }, 'supersedes', path);
  if (problem !== undefined) {
    throw new PuniRecordValueRefused({
      details: { key: 'supersedes', problem, form: recordKeyForms.supersedes },
    });
  }
  const refuse = (reason: string) =>
    new PuniSupersededRecordRefused({ details: { path, problem: reason } });
  const record = locate(files, path);
  if (record === undefined) throw refuse('is not a record in a kind directory');
  const { kind } = record;
  if (draft.rules >= supersedesListEpoch && kind !== draft.kind) {
    throw refuse(`is of kind ${kind}, not ${draft.kind}`);
  }
  const read = files.readText(record.path);
  const frontMatter = parseFrontMatter(read);
  if (!('fields' in frontMatter)) throw refuse('has front matter that cannot be read');
  const later = frontMatter.fields.find(({ key }) => key === 'superseded-by');
  if (isHalfFiled && later?.value === by) return undefined;
  if (later !== undefined) throw refuse(`is already superseded by ${later.value}`);
  // A record that holds no stamp, or is not replaced by one that has an author, gains none.
  const stamp: Readonly<Record<string, string>> =
    draft.author === undefined
      ? {}
      : { 'updated-at': formatInstant(now), 'updated-by': draft.author };
  return { path: record.path, read, text: addSupersededBy(changeFields(read, stamp), by) };
}

/**
 * Each record `draft` supersedes, by path, with what {@link supersede} gives it, if anything.
 *
 * @throws PuniRecordValueRefused as {@link supersede} does.
 * @throws PuniSupersededRecordRefused as {@link supersede} does, when several are named before
 *   {@link supersedesListEpoch}, or when one is named twice.
 */
function supersedeAll(
  files: PuniCheckoutFiles,
  draft: PuniRecordDraft,
  by: string,
  isHalfFiled: boolean,
  now: Date,
): Map<string, Superseding | undefined> {
  const superseded = new Map<string, Superseding | undefined>();
  if (draft.supersedes === undefined) return superseded;
  const paths = listSuperseded(draft.supersedes).map(nameRecord);
  if (paths.length > 1 && draft.rules < supersedesListEpoch) {
    const problem = `names several records, which rules epoch ${String(supersedesListEpoch)} allows; puni.json pins ${String(draft.rules)}`;
    throw new PuniSupersededRecordRefused({ details: { path: draft.supersedes, problem } });
  }
  for (const path of paths) {
    if (superseded.has(path)) {
      throw new PuniSupersededRecordRefused({ details: { path, problem: 'is repeated' } });
    }
    superseded.set(path, supersede(files, path, by, draft, isHalfFiled, now));
  }
  return superseded;
}

/**
 * Whether `held` is the record of `fields` and `body`. The system-state commit and its stamps may be
 * others: a filing that stopped half-way is repeated at whatever commit and time it is by then.
 */
function isSameFiling(held: string, fields: PuniRecordFields, body: string): boolean {
  const frontMatter = parseFrontMatter(held);
  if (!('fields' in frontMatter)) return false;
  const valueOf = (wanted: string) => frontMatter.fields.find(({ key }) => key === wanted)?.value;
  const stamps =
    fields.stamps === undefined
      ? undefined
      : {
          ...fields.stamps,
          ...Object.fromEntries(
            statusFieldOrder
              .filter((key) => key !== 'status')
              .map((key) => [key, valueOf(key) ?? '']),
          ),
        };
  return held === formatRecord({ ...fields, commit: valueOf('commit') ?? '', stamps }, body);
}

/** The status and stamps of a record made at `at` when it is filed. */
function statusFieldsOf(draft: PuniRecordDraft, at: Date): PuniRecordStatusFields {
  const { author } = draft;
  if (author === undefined) {
    const details = {
      key: 'created-by',
      problem: 'is missing',
      form: recordKeyForms['created-by'],
    };
    throw new PuniRecordValueRefused({ details });
  }
  const made = formatInstant(at);
  return {
    status: draft.status ?? firstStatuses[draft.kind],
    'prev-status': 'none',
    'status-changed-at': made,
    'status-changed-by': author,
    'created-at': made,
    'created-by': author,
    'updated-at': made,
    'updated-by': author,
  };
}

/** The {@link PuniRecordsCatalog}; a record it files without a date is dated today in UTC by `clock`. */
export function createRecordsCatalog({
  clock,
  fileSystem,
}: Pick<PuniRecordsRequirements, 'clock' | 'fileSystem'>): PuniRecordsCatalog {
  /** The record other than `by` whose front matter, as it is now, says it supersedes one of `paths`. */
  const findRival = (files: PuniCheckoutFiles, paths: readonly string[], by: string) => {
    for (const directory of recordPlaces) {
      if (files.describe(directory) !== 'directory') continue;
      for (const { name, kind } of fileSystem.list(join(files.root, directory))) {
        const rival = `${directory}/${name}`;
        if (kind !== 'file' || nameRecord(rival) === by) continue;
        const frontMatter = parseFrontMatter(files.readText(rival));
        const fields = 'fields' in frontMatter ? frontMatter.fields : [];
        const named = fields.flatMap(({ key, value }) =>
          key === 'supersedes' ? listSuperseded(value).map(nameRecord) : [],
        );
        const path = paths.find((candidate) => named.includes(candidate));
        if (path !== undefined) return { path, rival };
      }
    }
    return undefined;
  };
  /**
   * Adds the backlinks `superseded` to the record at `by`, which already names them. It is removed
   * again when it `isNew` and one of them cannot be added before any was.
   *
   * Of two filings that both exist and look for a rival, at least one sees the other, so two never
   * both get past here with one predecessor.
   */
  const addBacklinks = (
    files: PuniCheckoutFiles,
    by: string,
    place: string,
    superseded: ReadonlyMap<string, Superseding | undefined>,
    isNew: boolean,
  ): void => {
    let isBegun = !isNew;
    const refuse = (path: string, problem: string): never => {
      if (!isBegun) fileSystem.remove(join(files.root, place));
      throw new PuniSupersededRecordRefused({ details: { path, problem } });
    };
    const found = findRival(files, [...superseded.keys()], by);
    if (found !== undefined) {
      const { path, rival } = found;
      refuse(path, `is also superseded by ${rival}; if that was not finished, repeat or remove it`);
    }
    for (const [path, backlink] of superseded) {
      if (backlink === undefined) continue;
      const { path: held } = backlink;
      if (files.describe(held) !== 'file' || files.readText(held) !== backlink.read) {
        refuse(path, 'changed while it was being superseded; file it again');
      }
      files.write(held, backlink.text);
      isBegun = true;
    }
  };
  return {
    list: (files) =>
      files.listVisible(repositoryScope).flatMap((path) => {
        const place = placeRecord(path);
        return place === undefined ? [] : [{ path, kind: place.kind, name: place.name }];
      }),
    locate,
    readFrontMatter: (files, path) => parseFrontMatter(files.readText(path)),
    file(files: PuniCheckoutFiles, draft) {
      const kinds = recordKindsAt(draft.rules);
      if (!kinds.includes(draft.kind)) {
        const problem = `is ${draft.kind}, which rules epoch ${String(planningKindsEpoch)} allows; puni.json pins ${String(draft.rules)}`;
        const form = `one of ${kinds.join(', ')}`;
        throw new PuniRecordValueRefused({ details: { key: 'kind', problem, form } });
      }
      const title = draft.title.trim();
      const isStamped = hasStatus(draft.rules);
      const now = clock.now();
      const stamps = isStamped ? statusFieldsOf(draft, draft.createdAt ?? now) : undefined;
      const date =
        stamps?.['created-at'].slice(0, 10) ?? draft.date ?? now.toISOString().slice(0, 10);
      const slug = slugifyTitle(title);
      const nameOf = (text: string) => `${recordDirectories[draft.kind]}/${date}-${text}.md`;
      const isTaken =
        files.describe(nameOf(slug)) !== 'absent' || locate(files, nameOf(slug)) !== undefined;
      const suffix = isTaken && draft.suffix !== undefined ? `-${draft.suffix}` : '';
      const name = nameOf(`${slug}${suffix}`);
      const path =
        stamps === undefined
          ? name
          : `${statusDirectory(draft.kind, stamps.status)}/${posix.basename(name)}`;
      const supersedes =
        stamps === undefined || draft.supersedes === undefined
          ? draft.supersedes
          : listSuperseded(draft.supersedes).map(nameRecord).join(', ');
      const fields = readRecordFields({
        ...draft,
        date,
        supersedes,
        stamps,
        isYaml: isStamped,
      });
      if (!isCalendarDate(date)) {
        const details = { key: 'date', problem: `is ${date}`, form: recordKeyForms.date };
        throw new PuniRecordValueRefused({ details });
      }
      const judged = [
        ...fieldOrder.map((key) => [key, fields[key]] as const),
        ...(stamps === undefined ? [] : statusFieldOrder.map((key) => [key, stamps[key]] as const)),
      ];
      for (const [key, value] of judged) {
        const problem = judgeRecordValue({ path, kind: draft.kind }, key, value);
        if (problem !== undefined) {
          throw new PuniRecordValueRefused({
            details: { key, problem, form: recordKeyForms[key] },
          });
        }
      }
      if (slug === '') throw new PuniRecordTitleUnsluggable({ details: { title } });
      const held = files.describe(path);
      const isHalfFiled =
        held === 'file' &&
        draft.supersedes !== undefined &&
        isSameFiling(files.readText(path), fields, readBody(draft, title, fileSystem));
      const elsewhere = locate(files, name);
      if (elsewhere !== undefined && elsewhere.path !== path) {
        throw new PuniRecordExists({ details: { path: elsewhere.path } });
      }
      if (held !== 'absent' && !isHalfFiled) throw new PuniRecordExists({ details: { path } });
      const by = stamps === undefined ? path : name;
      const superseded = supersedeAll(files, draft, by, isHalfFiled, now);
      if (isHalfFiled && [...superseded.values()].every((backlink) => backlink === undefined)) {
        throw new PuniRecordExists({ details: { path } });
      }
      const body = readBody(draft, title, fileSystem);
      const problem = judgeReviewBody(draft.kind, body);
      if (problem !== undefined) throw new PuniRecordBodyRefused({ details: { problem } });
      if (!isHalfFiled && files.createFile(path, formatRecord(fields, body)) === 'exists') {
        throw new PuniRecordExists({ details: { path } });
      }
      addBacklinks(files, by, path, superseded, !isHalfFiled);
      return path;
    },
    changeStatus(files, { record: named, status, author }) {
      const refuse = (problem: string): never => {
        throw new PuniRecordStatusRefused({ details: { path: named, problem } });
      };
      const copies = locateAll(files, named);
      const [first] = copies;
      if (first === undefined) return refuse('is no record');
      const { kind } = first;
      if (!isRecordStatus(status)) {
        return refuse(
          `has no status ${JSON.stringify(status)}; it is one of ${recordStatuses.join(', ')}`,
        );
      }
      const path = `${statusDirectory(kind, status)}/${posix.basename(first.path)}`;
      const record = copies.length === 2 ? copies.find((copy) => copy.path !== path) : first;
      const text = record === undefined ? '' : files.readText(record.path);
      const previous = statusIn(text);
      const remove = (gone: string) => {
        fileSystem.remove(join(files.root, gone));
      };
      // A move that stopped after its new copy: the copy says it came from where the record lies.
      if (
        record !== undefined &&
        copies.length === 2 &&
        copies.some((copy) => copy.path === path)
      ) {
        const held = files.readText(path);
        const isCopy = statusIn(held) === status && statusIn(held, 'prev-status') === previous;
        if (isCopy && isRecordStatus(previous)) {
          remove(record.path);
          return { path, from: record.path, previous };
        }
      }
      if (record === undefined || copies.length > 1) {
        return refuse(`lies in more than one place: ${copies.map((copy) => copy.path).join(', ')}`);
      }
      if (!isRecordStatus(previous)) return refuse('holds no status');
      if (previous === status) return refuse(`is ${status} already`);
      const lies = placeRecord(record.path)?.status;
      if (lies !== previous) return refuse(`says it is ${previous} and lies elsewhere`);
      const at = formatInstant(clock.now());
      const changed = changeFields(text, {
        status,
        'prev-status': previous,
        'status-changed-at': at,
        'status-changed-by': author,
        'updated-at': at,
        'updated-by': author,
      });
      // The old file goes last: a move that stops between leaves two, which the records check
      // names and the same move finishes.
      if (files.createFile(path, changed) === 'exists')
        return refuse(`cannot move: ${path} exists`);
      const now = locateAll(files, named).map((copy) => copy.path);
      if (now.length !== 2 || !now.includes(record.path)) {
        remove(path);
        return refuse(
          `cannot move: another move made ${now.filter((at) => at !== path).join(', ')}`,
        );
      }
      remove(record.path);
      return { path, from: record.path, previous };
    },
  };
}
