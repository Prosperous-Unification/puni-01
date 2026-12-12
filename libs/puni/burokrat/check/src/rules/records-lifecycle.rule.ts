import { posix } from 'node:path';
import {
  parseFrontMatter,
  type PuniIntegrationChange,
  recordPlaces,
} from '@puni-monorepo/shared-checkout';
import {
  isRecordKey,
  isRecordStatus,
  judgeRecordValue,
  judgeStatusFields,
  listSuperseded,
  type PuniRecordFile,
  type PuniRecordStatus,
  readRecordBody,
  recordNameOf,
  recordPlaceOf,
  recordStatuses,
} from '@puni-monorepo/shared-records';
import type { PuniRepositoryRule, PuniRuleBreach } from '../finding';

const statusKeys = ['status', 'prev-status', 'status-changed-at'] as const;

const stampKeys = [...statusKeys, 'status-changed-by', 'updated-at', 'updated-by'] as const;

const changingKeys: readonly string[] = [...stampKeys, 'superseded-by'];

interface RecordText {
  readonly file: PuniRecordFile;
  readonly text: string;
}

interface ReadRecord {
  readonly fields: ReadonlyMap<string, string>;
  readonly stableKeys: readonly string[];
  readonly isKeyRepeated: boolean;
  readonly keptLines: readonly string[];
  readonly body: string;
}

function keyOfLine(line: string): string {
  return line.slice(0, Math.max(0, line.indexOf(':')));
}

function readRecord(text: string): ReadRecord | undefined {
  const frontMatter = parseFrontMatter(text);
  const body = readRecordBody(text);
  if ('problem' in frontMatter || body === undefined) return undefined;
  const keys = frontMatter.fields.map(({ key }) => key);
  return {
    fields: new Map(frontMatter.fields.map(({ key, value }) => [key, value])),
    stableKeys: keys.filter((key) => key !== 'superseded-by'),
    isKeyRepeated: new Set(keys).size < keys.length,
    keptLines: text
      .slice(0, text.length - body.length)
      .split(/(?<=\n)/u)
      .filter((line) => !changingKeys.includes(keyOfLine(line))),
    body,
  };
}

function allowsMove(from: PuniRecordStatus, to: PuniRecordStatus): boolean {
  const said = new Map([
    ['prev-status', from],
    ['status', to],
  ]);
  return judgeStatusFields(said).length === 0;
}

function listReachableStatuses(from: PuniRecordStatus): ReadonlySet<PuniRecordStatus> {
  const reached = new Set([from]);
  for (const status of reached) {
    for (const to of recordStatuses) if (allowsMove(status, to)) reached.add(to);
  }
  return reached;
}

// A merge can bring several moves that the individual commits have already been judged for.
function judgeMove(
  { isMerge }: PuniIntegrationChange,
  before: ReadRecord,
  after: ReadRecord,
): string | undefined {
  const from = before.fields.get('status') ?? '';
  const previous = after.fields.get('prev-status') ?? '';
  const to = after.fields.get('status') ?? '';
  const isMove =
    isRecordStatus(from) &&
    isRecordStatus(previous) &&
    isRecordStatus(to) &&
    (isMerge ? listReachableStatuses(from).has(previous) : previous === from) &&
    allowsMove(previous, to);
  if (isMove) return undefined;
  const problem = isMerge
    ? 'which no run of allowed moves gives'
    : 'which is not one allowed move; commit each move on its own';
  return `goes from status ${from} to ${to} with prev-status ${previous}, ${problem}`;
}

function judgeStamps(
  change: PuniIntegrationChange,
  file: PuniRecordFile,
  before: ReadRecord,
  after: ReadRecord,
): string[] {
  const isChanged = (key: string) => before.fields.get(key) !== after.fields.get(key);
  const isMoved = statusKeys.some(isChanged);
  const move = isMoved ? judgeMove(change, before, after) : undefined;
  if (move !== undefined) return [move];
  const problems = ['status-changed-at', 'updated-at'].flatMap((key) =>
    (after.fields.get(key) ?? '') < (before.fields.get(key) ?? '')
      ? [`takes ${key} back, as one restored to an earlier state does`]
      : [],
  );
  const isOperation = isMoved || isChanged('superseded-by');
  const idle = stampKeys.filter(
    (key) => isChanged(key) && !(key === 'status-changed-by' ? isMoved : isOperation),
  );
  if (idle.length > 0) {
    problems.push(`changes ${idle.join(', ')} with neither a status move nor a supersession`);
  }
  const values = [...after.fields].flatMap(([key, value]) => {
    if (!changingKeys.includes(key) || !isRecordKey(key)) return [];
    const problem = judgeRecordValue(file, key, value);
    return problem === undefined ? [] : [`${key} ${problem}`];
  });
  return [...problems, ...values, ...(isMoved ? judgeStatusFields(after.fields) : [])];
}

function findResult(change: PuniIntegrationChange, name: string): RecordText | undefined {
  const kind = recordPlaceOf(name)?.kind;
  if (kind === undefined) return undefined;
  const read = (path: string, text: string | undefined) =>
    text === undefined ? [] : [{ file: { path, kind, name }, text }];
  const [changed] = change.files.flatMap(({ path, after }) =>
    recordNameOf(path) === name ? read(path, after) : [],
  );
  if (changed !== undefined) return changed;
  for (const place of recordPlaces) {
    const path = `${place}/${posix.basename(name)}`;
    if (recordPlaceOf(path)?.name !== name) continue;
    const [held] = read(path, change.readResult(path));
    if (held !== undefined) return held;
  }
  return undefined;
}

function judgeSupersededBy(
  change: PuniIntegrationChange,
  name: string,
  before: ReadRecord,
  after: ReadRecord,
): string[] {
  const [was, is] = [before.fields.get('superseded-by'), after.fields.get('superseded-by')];
  if (is === was) return [];
  if (is === undefined) return [`drops superseded-by: ${was ?? ''}`];
  if (was !== undefined) return [`changes superseded-by from ${was} to ${is}`];
  const successor = findResult(change, recordNameOf(posix.normalize(is)));
  const supersedes =
    successor === undefined ? undefined : readRecord(successor.text)?.fields.get('supersedes');
  const isAnswered = listSuperseded(supersedes ?? '').some(
    (path) => recordNameOf(posix.normalize(path)) === name,
  );
  return isAnswered ? [] : [`gains superseded-by: ${is}, which does not say supersedes: ${name}`];
}

function judgeKept(before: ReadRecord, after: ReadRecord): string[] {
  const keys = new Set(
    [
      ...before.keptLines.filter((line) => !after.keptLines.includes(line)),
      ...after.keptLines.filter((line) => !before.keptLines.includes(line)),
    ].map(keyOfLine),
  );
  const isReordered =
    after.isKeyRepeated ||
    before.stableKeys.join() !== after.stableKeys.join() ||
    before.keptLines.join('') !== after.keptLines.join('');
  if (keys.size === 0 && isReordered) return ['adds, drops or reorders front matter keys'];
  return keys.size === 0 ? [] : [`changes ${[...keys].join(', ')}`];
}

function judgeSuccession(
  change: PuniIntegrationChange,
  { text: was }: RecordText,
  { file, text: is }: RecordText,
): string[] {
  const [before, after] = [readRecord(was), readRecord(is)];
  if (before === undefined || after === undefined) {
    return was === is ? [] : ['changes a record whose front matter cannot be read'];
  }
  return [
    ...(before.body === after.body ? [] : ['changes its body']),
    ...judgeKept(before, after),
    ...judgeStamps(change, file, before, after),
    ...judgeSupersededBy(change, file.name, before, after),
  ];
}

function judgeFiledRecords(change: PuniIntegrationChange): PuniRuleBreach[] {
  const textsOf = (side: 'before' | 'after'): RecordText[] =>
    change.files.flatMap((file) => {
      const place = recordPlaceOf(file.path);
      const text = file[side];
      if (place === undefined || text === undefined) return [];
      return [{ file: { path: file.path, kind: place.kind, name: place.name }, text }];
    });
  const results = textsOf('after');
  return textsOf('before').flatMap((before) => {
    const { name, path } = before.file;
    const changed = results.filter(({ file }) => file.name === name);
    const kept = changed.length > 0 ? undefined : findResult(change, name);
    const after = kept === undefined ? changed : [kept];
    if (after.length === 0) return [{ path, message: 'is a filed record the commit removes' }];
    return after.flatMap((successor) =>
      judgeSuccession(change, before, successor).map((message) => ({
        path: successor.file.path,
        message,
      })),
    );
  });
}

/** A record is filed once a commit holds it, a draft too; a rewrite reverted later is still one. */
export const judgeRecordLifecycle: PuniRepositoryRule = {
  id: 'records.lifecycle',
  since: 20,
  remedy:
    'keep the record as it was before the commit: rewrite the commit while it is unmerged; once it is merged, add a removed record back, and correct a changed one with a new record that supersedes it; only puni burokrat record status and filing a record that supersedes it edit a filed record',
  judge: ({ commit }) =>
    commit === undefined
      ? []
      : judgeFiledRecords(commit.readIntegration((path) => recordPlaceOf(path) !== undefined)),
};
