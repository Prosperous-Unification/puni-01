import { join, posix } from 'node:path';
import {
  type CheckoutFiles,
  FileUnreadable,
  parseFrontMatter,
  planningKindsEpoch,
  recordDirectories,
  recordKinds,
  recordKindsAt,
  repositoryScope,
} from '@puni-monorepo/shared-checkout';
import { describeCause } from '@puni-monorepo/shared-failures';
import type { RecordDraft, RecordsCatalog, RecordsRequirements } from './contract';
import {
  BodyFileMissing,
  RecordBodyRefused,
  RecordExists,
  RecordTitleUnsluggable,
  RecordValueRefused,
  SupersededRecordRefused,
} from './failures';
import {
  addSupersededBy,
  fieldOrder,
  formatRecord,
  listSuperseded,
  readRecordFields,
  type RecordFields,
  slugifyTitle,
} from './record-text';
import { supersedesListEpoch } from './records-schema';
import { isCalendarDate, judgeRecordValue, recordKeyForms } from './record-values';
import { judgeReviewBody } from './review-markdown';

/**
 * The body of `draft`: inline Markdown, its body file's text, or `# <title>` and an empty
 * `## <heading>` section for each of its `sections`.
 *
 * @throws RecordBodyRefused when both body sources are supplied.
 * @throws BodyFileMissing when the body file names nothing.
 * @throws FileUnreadable when it exists but cannot be read.
 */
function readBody(
  draft: RecordDraft,
  title: string,
  fileSystem: RecordsRequirements['fileSystem'],
): string {
  const { body, bodyFile, sections = [] } = draft;
  if (body !== undefined) {
    if (bodyFile !== undefined) {
      throw new RecordBodyRefused({ details: { problem: 'must have only one source' } });
    }
    return body;
  }
  if (bodyFile === undefined) {
    return [`# ${title}`, ...sections.map((heading) => `## ${heading}`)].join('\n\n');
  }
  if (fileSystem.stat(bodyFile, 'follow') === 'absent') {
    throw new BodyFileMissing({ details: { path: bodyFile } });
  }
  try {
    return fileSystem.readText(bodyFile);
  } catch (cause) {
    throw new FileUnreadable({ details: { path: bodyFile, reason: describeCause(cause) }, cause });
  }
}

/** A record to be superseded: its text as it was read, and that text with its backlink. */
interface Superseding {
  readonly read: string;
  readonly text: string;
}

/**
 * The record at `path` with `superseded-by: <by>` added, after judging that `path` is
 * a record file directly inside a kind directory, of the kind of `draft` from
 * {@link supersedesListEpoch}, that its front matter parses and that it is not already superseded,
 * but by `by` itself when `isHalfFiled`: then there is nothing to add.
 *
 * @throws RecordValueRefused when `path` is empty, absolute or leaves the repository.
 * @throws SupersededRecordRefused naming the first problem otherwise.
 */
function supersede(
  files: CheckoutFiles,
  path: string,
  by: string,
  draft: RecordDraft,
  isHalfFiled: boolean,
): Superseding | undefined {
  const kind = recordKinds.find(
    (candidate) => posix.dirname(path) === recordDirectories[candidate],
  );
  const problem = judgeRecordValue({ path, kind: kind ?? 'plan' }, 'supersedes', path);
  if (problem !== undefined) {
    throw new RecordValueRefused({
      details: { key: 'supersedes', problem, form: recordKeyForms.supersedes },
    });
  }
  const refuse = (reason: string) =>
    new SupersededRecordRefused({ details: { path, problem: reason } });
  if (kind === undefined || files.describe(path) !== 'file') {
    throw refuse('is not a record in a kind directory');
  }
  if (draft.rules >= supersedesListEpoch && kind !== draft.kind) {
    throw refuse(`is of kind ${kind}, not ${draft.kind}`);
  }
  const read = files.readText(path);
  const frontMatter = parseFrontMatter(read);
  if (!('fields' in frontMatter)) throw refuse('has front matter that cannot be read');
  const later = frontMatter.fields.find(({ key }) => key === 'superseded-by');
  if (isHalfFiled && later?.value === by) return undefined;
  if (later !== undefined) throw refuse(`is already superseded by ${later.value}`);
  return { read, text: addSupersededBy(read, by) };
}

/**
 * Each record `draft` supersedes, by path, with what {@link supersede} gives it, if anything.
 *
 * @throws RecordValueRefused as {@link supersede} does.
 * @throws SupersededRecordRefused as {@link supersede} does, when several are named before
 *   {@link supersedesListEpoch}, or when one is named twice.
 */
function supersedeAll(
  files: CheckoutFiles,
  draft: RecordDraft,
  by: string,
  isHalfFiled: boolean,
): Map<string, Superseding | undefined> {
  const superseded = new Map<string, Superseding | undefined>();
  if (draft.supersedes === undefined) return superseded;
  const paths = listSuperseded(draft.supersedes);
  if (paths.length > 1 && draft.rules < supersedesListEpoch) {
    const problem = `names several records, which rules epoch ${String(supersedesListEpoch)} allows; puni.json pins ${String(draft.rules)}`;
    throw new SupersededRecordRefused({ details: { path: draft.supersedes, problem } });
  }
  for (const path of paths) {
    if (superseded.has(path)) {
      throw new SupersededRecordRefused({ details: { path, problem: 'is repeated' } });
    }
    superseded.set(path, supersede(files, path, by, draft, isHalfFiled));
  }
  return superseded;
}

/**
 * Whether `held` is the record of `fields` and `body`. The system-state commit may be another one:
 * a filing that stopped half-way is repeated at whatever commit is there by then.
 */
function isSameFiling(held: string, fields: RecordFields, body: string): boolean {
  const frontMatter = parseFrontMatter(held);
  if (!('fields' in frontMatter)) return false;
  const commit = frontMatter.fields.find(({ key }) => key === 'commit')?.value ?? '';
  return held === formatRecord({ ...fields, commit }, body);
}

/** The {@link RecordsCatalog}; a record it files without a date is dated today in UTC by `clock`. */
export function createRecordsCatalog({
  clock,
  fileSystem,
}: Pick<RecordsRequirements, 'clock' | 'fileSystem'>): RecordsCatalog {
  /** The record other than `by` whose front matter, as it is now, says it supersedes one of `paths`. */
  const findRival = (files: CheckoutFiles, paths: readonly string[], by: string) => {
    for (const directory of Object.values(recordDirectories)) {
      if (files.describe(directory) !== 'directory') continue;
      for (const { name, kind } of fileSystem.list(join(files.root, directory))) {
        const rival = `${directory}/${name}`;
        if (kind !== 'file' || rival === by) continue;
        const frontMatter = parseFrontMatter(files.readText(rival));
        const fields = 'fields' in frontMatter ? frontMatter.fields : [];
        const named = fields.flatMap(({ key, value }) =>
          key === 'supersedes' ? listSuperseded(value) : [],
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
    files: CheckoutFiles,
    by: string,
    superseded: ReadonlyMap<string, Superseding | undefined>,
    isNew: boolean,
  ): void => {
    let isBegun = !isNew;
    const refuse = (path: string, problem: string): never => {
      if (!isBegun) fileSystem.remove(join(files.root, by));
      throw new SupersededRecordRefused({ details: { path, problem } });
    };
    const found = findRival(files, [...superseded.keys()], by);
    if (found !== undefined) {
      const { path, rival } = found;
      refuse(path, `is also superseded by ${rival}; if that was not finished, repeat or remove it`);
    }
    for (const [path, backlink] of superseded) {
      if (backlink === undefined) continue;
      if (files.describe(path) !== 'file' || files.readText(path) !== backlink.read) {
        refuse(path, 'changed while it was being superseded; file it again');
      }
      files.write(path, backlink.text);
      isBegun = true;
    }
  };
  return {
    list: (files) =>
      files.listVisible(repositoryScope).flatMap((path) => {
        const kind = recordKinds.find(
          (candidate) => posix.dirname(path) === recordDirectories[candidate],
        );
        return kind === undefined ? [] : [{ path, kind }];
      }),
    readFrontMatter: (files, path) => parseFrontMatter(files.readText(path)),
    file(files: CheckoutFiles, draft) {
      const kinds = recordKindsAt(draft.rules);
      if (!kinds.includes(draft.kind)) {
        const problem = `is ${draft.kind}, which rules epoch ${String(planningKindsEpoch)} allows; puni.json pins ${String(draft.rules)}`;
        const form = `one of ${kinds.join(', ')}`;
        throw new RecordValueRefused({ details: { key: 'kind', problem, form } });
      }
      const title = draft.title.trim();
      const date = draft.date ?? clock.now().toISOString().slice(0, 10);
      const slug = slugifyTitle(title);
      const pathOf = (name: string) => `${recordDirectories[draft.kind]}/${date}-${name}.md`;
      const isTaken = files.describe(pathOf(slug)) !== 'absent';
      const suffix = isTaken && draft.suffix !== undefined ? `-${draft.suffix}` : '';
      const path = pathOf(`${slug}${suffix}`);
      const fields = readRecordFields({ ...draft, date });
      if (!isCalendarDate(date)) {
        const details = { key: 'date', problem: `is ${date}`, form: recordKeyForms.date };
        throw new RecordValueRefused({ details });
      }
      for (const key of fieldOrder) {
        const problem = judgeRecordValue({ path, kind: draft.kind }, key, fields[key]);
        if (problem !== undefined) {
          throw new RecordValueRefused({ details: { key, problem, form: recordKeyForms[key] } });
        }
      }
      if (slug === '') throw new RecordTitleUnsluggable({ details: { title } });
      const held = files.describe(path);
      const isHalfFiled =
        held === 'file' &&
        draft.supersedes !== undefined &&
        isSameFiling(files.readText(path), fields, readBody(draft, title, fileSystem));
      if (held !== 'absent' && !isHalfFiled) throw new RecordExists({ details: { path } });
      const superseded = supersedeAll(files, draft, path, isHalfFiled);
      if (isHalfFiled && [...superseded.values()].every((backlink) => backlink === undefined)) {
        throw new RecordExists({ details: { path } });
      }
      const body = readBody(draft, title, fileSystem);
      const problem = judgeReviewBody(draft.kind, body);
      if (problem !== undefined) throw new RecordBodyRefused({ details: { problem } });
      if (!isHalfFiled && files.createFile(path, formatRecord(fields, body)) === 'exists') {
        throw new RecordExists({ details: { path } });
      }
      addBacklinks(files, path, superseded, !isHalfFiled);
      return path;
    },
  };
}
