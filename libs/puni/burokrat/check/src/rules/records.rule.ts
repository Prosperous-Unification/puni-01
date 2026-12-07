import { posix } from 'node:path';
import {
  type PuniCheckoutEntry,
  compareBytes,
  formatScalar,
  parseFrontMatter,
} from '@puni-monorepo/shared-checkout';
import { findCycles } from '@puni-monorepo/shared-graph';
import {
  describeSchema,
  groupDirectoriesAt,
  isCalendarDate,
  isRecordKey,
  isReviewRecordKind,
  judgeStatusFields,
  judgeRecordValue,
  judgeReviewBody,
  listSuperseded,
  hasStatus,
  isRecordStatus,
  nameRecord,
  optionalRecordKeys,
  planningKindsEpoch,
  recordStatusEpoch,
  recordStatuses,
  readRecordBody,
  readRecordData,
  type PuniRecordDataSchemas,
  recordDataSchemas,
  type PuniRecordFile,
  recordKeyForms,
  recordDirectories,
  recordKinds,
  recordNamePattern,
  recordsTopLevel,
  requiredKeysAt,
  supersedesListEpoch,
} from '@puni-monorepo/shared-records';
import type { PuniRuleBreach, PuniRepositoryRule, PuniRuleReading } from '../finding';

/** Runs `judge` over the visible record files. */
function judgeRecordFiles(
  { files, records }: PuniRuleReading,
  judge: (recordFiles: readonly PuniRecordFile[]) => PuniRuleBreach[],
): PuniRuleBreach[] {
  return judge(records.list(files));
}

/**
 * The records layout, over the paths git shows: only the names in {@link recordsTopLevel} at the
 * top level, only kind directories in `nav/` and `bur/`, and only regular files directly in a
 * kind directory. `dash/` is not inspected. Ignored files and empty directories are invisible.
 * Its kind directories are those before {@link judgePlanningLayout}, which replaces it, starts.
 */
export const judgeRecordsLayout: PuniRepositoryRule = {
  id: 'records.layout',
  since: 1,
  until: planningKindsEpoch,
  remedy: 'move or remove it; the records AGENTS.md says where each kind of record goes',
  judge: ({ files }) => judgeLayout(files.listVisibleEntries(), planningKindsEpoch - 1),
};

/** {@link judgeRecordsLayout} with the kind directories of inspections and intents. */
export const judgePlanningLayout: PuniRepositoryRule = {
  id: judgeRecordsLayout.id,
  since: planningKindsEpoch,
  until: recordStatusEpoch,
  remedy: judgeRecordsLayout.remedy,
  judge: ({ files }) => judgeLayout(files.listVisibleEntries(), planningKindsEpoch),
};

/**
 * {@link judgePlanningLayout}, where a kind directory holds only those of the statuses of its kind,
 * each only regular files, and no record lies in two of them.
 */
export const judgeStatusLayout: PuniRepositoryRule = {
  id: judgeRecordsLayout.id,
  since: recordStatusEpoch,
  remedy:
    'move or remove it; the records AGENTS.md says where each kind of record goes, and puni burokrat record status moves one',
  judge: ({ files }) => {
    const entries = files.listVisibleEntries();
    return [...judgeLayout(entries, recordStatusEpoch), ...judgeRepeated(entries)];
  },
};

/** The records of `entries` that lie in more than one status's directory. */
function judgeRepeated(entries: readonly PuniCheckoutEntry[]): PuniRuleBreach[] {
  const paths = new Map<string, string[]>();
  for (const { path } of entries) {
    const name = nameRecord(path);
    if (name !== path) paths.set(name, [...(paths.get(name) ?? []), path]);
  }
  return [...paths.values()].flatMap((same) =>
    same.length < 2
      ? []
      : [
          {
            path: same[0] ?? '.',
            about: same,
            message: `is the same record as ${same.slice(1).join(' and ')}; a record has one status`,
          },
        ],
  );
}

function judgeLayout(entries: readonly PuniCheckoutEntry[], rules: number): PuniRuleBreach[] {
  const groupDirectories = groupDirectoriesAt(rules);
  const found = new Map<string, string>();
  const allowedTop = Object.keys(recordsTopLevel).join(', ');
  for (const { path, kind } of entries) {
    const [top = '', inner = '', ...rest] = path.split('/');
    const expected = recordsTopLevel[top];
    if (expected === undefined) {
      found.set(top, `is not part of the records layout; the top level holds only ${allowedTop}`);
      continue;
    }
    if ((expected === 'directory') !== path.includes('/')) {
      found.set(top, `must be a ${expected}`);
      continue;
    }
    const names = groupDirectories.get(top);
    if (names === undefined) continue;
    if (rest.length === 0 || !names.includes(inner)) {
      const message = `is not a kind directory; ${top}/ holds only the directories ${names.join(', ')}`;
      found.set(`${top}/${inner}`, message);
      continue;
    }
    const message = 'is not a regular file; a kind directory holds only record files';
    const of = recordKinds.find((each) => recordDirectories[each] === `${top}/${inner}`);
    if (rules >= recordStatusEpoch && of !== undefined) {
      const [status = '', ...below] = rest;
      if (below.length === 0 || !isRecordStatus(status)) {
        const only = `${top}/${inner}/ holds only the directories ${recordStatuses.join(', ')}`;
        found.set(`${top}/${inner}/${status}`, `is not a status directory; ${only}`);
      } else if (below.length > 1) {
        found.set(`${top}/${inner}/${status}/${below[0] ?? ''}`, message);
      } else if (kind !== 'file') found.set(path, message);
      continue;
    }
    if (rest.length > 1) found.set(`${top}/${inner}/${rest[0] ?? ''}`, message);
    else if (kind !== 'file') found.set(path, message);
  }
  return [...found]
    .sort(([left], [right]) => compareBytes(left, right))
    .map(([path, message]) => ({ path, message }));
}

/** Every record file is named `YYYY-MM-DD-<slug>.md` with a real calendar date. */
export const judgeRecordNames: PuniRepositoryRule = {
  id: 'records.name',
  since: 1,
  remedy: 'rename it YYYY-MM-DD-<slug>.md with git mv, and keep its date or created-at on that day',
  judge: (reading) =>
    judgeRecordFiles(reading, (recordFiles) =>
      recordFiles.flatMap(({ path }) => {
        const name = recordNamePattern.exec(posix.basename(path));
        if (name?.[1] !== undefined && isCalendarDate(name[1])) return [];
        return [
          {
            path,
            message:
              'must be named YYYY-MM-DD-<slug>.md: a real calendar date, then lower-case letters and digits joined by single hyphens',
          },
        ];
      }),
    ),
};

/**
 * Every record file opens with front matter holding exactly the keys of
 * `requiredKeysAt`, optionally those of the optional record keys, each in its form. A
 * file without front matter gets one finding that states the whole schema.
 */
export const judgeRecordFrontMatter: PuniRepositoryRule = {
  id: 'records.front-matter',
  since: 1,
  until: recordStatusEpoch,
  remedy: 'correct the front matter as the message says',
  judge: (reading) => judgeFrontMatter(reading, recordStatusEpoch - 1),
};

/**
 * {@link judgeRecordFrontMatter}, where a record holds its status and stamps in place of its date,
 * these agree with each other, and the front matter is YAML that says what the record holds.
 */
export const judgeStatusFrontMatter: PuniRepositoryRule = {
  id: judgeRecordFrontMatter.id,
  since: recordStatusEpoch,
  remedy: judgeRecordFrontMatter.remedy,
  judge: (reading) => [
    ...judgeFrontMatter(reading, recordStatusEpoch),
    ...judgeRecordFiles(reading, (recordFiles) =>
      recordFiles.flatMap((file) => judgeYaml(file, reading)),
    ),
  ],
};

/** The lines of the front matter of `file` that YAML does not read as the value they hold. */
function judgeYaml(
  { path }: PuniRecordFile,
  { files, records }: PuniRuleReading,
): PuniRuleBreach[] {
  const frontMatter = records.readFrontMatter(files, path);
  if ('problem' in frontMatter) return [];
  const lines = files
    .readText(path)
    .split(/\r?\n/u)
    .slice(1, frontMatter.fields.length + 1);
  return frontMatter.fields.flatMap(({ key, value }, index) => {
    const written = (lines[index] ?? '').slice(key.length + 1);
    if (written.trim() === formatScalar(value) && /^(?: |$)/u.test(written)) return [];
    // Whole quotes that front matter took off are YAML of the same text.
    if (written.startsWith(' ') && /^["']/u.test(written.trim()) && written.trim() !== value)
      return [];
    const message = `${key} is not YAML that says what it holds; write ${key}: ${formatScalar(value)}`;
    return [{ path, message }];
  });
}

function judgeFrontMatter(reading: PuniRuleReading, rules: number): PuniRuleBreach[] {
  const { files, records } = reading;
  return judgeRecordFiles(reading, (recordFiles) =>
    recordFiles.flatMap((file) => {
      const frontMatter = records.readFrontMatter(files, file.path);
      const finding = (message: string): PuniRuleBreach => ({ path: file.path, message });
      if ('problem' in frontMatter) {
        return [
          frontMatter.problem === 'absent'
            ? finding(
                `does not open with front matter: a --- line, one "key: value" per line, then a --- line; ${describeSchema()}`,
              )
            : finding(
                `has a malformed front matter line ${JSON.stringify(frontMatter.line)}; each line is "key: value"`,
              ),
        ];
      }
      const findings: PuniRuleBreach[] = [];
      const seen = new Set<string>();
      const required = requiredKeysAt(rules);
      const allowed = [...Object.keys(required), ...Object.keys(optionalRecordKeys)];
      for (const { key, value } of frontMatter.fields) {
        if (seen.has(key)) findings.push(finding(`repeats the key ${key}; each key appears once`));
        seen.add(key);
        if (!isRecordKey(key) || !allowed.includes(key)) {
          findings.push(finding(`has the unknown key ${key}; the keys are ${allowed.join(', ')}`));
          continue;
        }
        const problem = judgeRecordValue(file, key, value);
        if (problem !== undefined) {
          findings.push(finding(`${key} ${problem}; expected ${recordKeyForms[key]}`));
        }
      }
      for (const [key, form] of Object.entries(required)) {
        if (!seen.has(key)) findings.push(finding(`has no ${key}; expected ${form}`));
      }
      if (hasStatus(rules)) {
        const held = new Map(frontMatter.fields.map(({ key, value }) => [key, value]));
        findings.push(...judgeStatusFields(held).map(finding));
      }
      return findings;
    }),
  );
}

/** Findings and assessment reviews hold a structured review body with consistent runs and scores. */
export const judgeReviewRecords: PuniRepositoryRule = {
  id: 'records.review',
  since: 1,
  remedy: 'file the review with the generated Markdown body and all required review fields',
  judge: (reading) =>
    judgeRecordFiles(reading, (recordFiles) =>
      recordFiles.flatMap(({ path, kind }) => {
        if (!isReviewRecordKind(kind)) return [];
        const text = reading.files.readText(path);
        if ('problem' in parseFrontMatter(text)) return [];
        const lines = text.split(/\r?\n/u);
        const start = lines.indexOf('---', 1) + 1;
        const body = lines.slice(lines[start] === '' ? start + 1 : start).join('\n');
        const message = judgeReviewBody(kind, body);
        return message === undefined ? [] : [{ path, message }];
      }),
    ),
};

/**
 * Each record of a kind with a schema in `schemas` holds data blocks as `readRecordData` requires.
 * Front matter that does not parse is the `records.front-matter` rule's.
 */
export function requireRecordData(schemas: PuniRecordDataSchemas): PuniRepositoryRule {
  return {
    id: 'records.data',
    since: 6,
    remedy:
      'make it hold exactly one json puni-data fenced block, valid against the schema its schema field names',
    judge: (reading) =>
      judgeRecordFiles(reading, (recordFiles) =>
        recordFiles.flatMap(({ path, kind }) => {
          if (schemas[kind] === undefined) return [];
          const body = readRecordBody(reading.files.readText(path));
          if (body === undefined) return [];
          const held = readRecordData(kind, body, schemas);
          return held.kind === 'invalid' ? held.problems.map((message) => ({ path, message })) : [];
        }),
      ),
  };
}

/** {@link requireRecordData} over the schemas `puni` knows. */
export const judgeRecordData: PuniRepositoryRule = requireRecordData(recordDataSchemas);

const opposite = { supersedes: 'superseded-by', 'superseded-by': 'supersedes' } as const;

type SupersessionKey = keyof typeof opposite;

function isSupersessionKey(key: string): key is SupersessionKey {
  return Object.hasOwn(opposite, key);
}

/**
 * Each record's supersession fields as `{ key, target }`, the target normalised: one per field, or
 * one per path of a `supersedes` where it is a list.
 */
function readSupersessions(
  reading: PuniRuleReading,
  recordFiles: readonly PuniRecordFile[],
  isList: boolean,
): Map<string, { readonly key: SupersessionKey; readonly target: string }[]> {
  const { files, records } = reading;
  return new Map(
    recordFiles.map(({ path, name }) => {
      const frontMatter = records.readFrontMatter(files, path);
      const fields = 'fields' in frontMatter ? frontMatter.fields : [];
      return [
        name,
        fields.flatMap(({ key, value }) => {
          if (!isSupersessionKey(key)) return [];
          const targets = isList && key === 'supersedes' ? listSuperseded(value) : [value];
          return targets.map((target) => ({ key, target: nameRecord(posix.normalize(target)) }));
        }),
      ];
    }),
  );
}

/**
 * The cycles of the supersession graph, each as its records sorted: a record waits for every
 * record it supersedes and for every record naming it in `superseded-by`, and a cycle is a
 * strongly connected set that can never be ordered. Targets that are not records are left out;
 * they are breaches of their own.
 */
function findSupersessionCycles(
  supersessions: ReadonlyMap<string, readonly { key: SupersessionKey; target: string }[]>,
): readonly (readonly string[])[] {
  const older = new Map<string, Set<string>>(
    [...supersessions.keys()].map((path) => [path, new Set()]),
  );
  for (const [path, fields] of supersessions) {
    for (const { key, target } of fields) {
      if (target === path || !supersessions.has(target)) continue;
      if (key === 'supersedes') older.get(path)?.add(target);
      else older.get(target)?.add(path);
    }
  }
  return findCycles(older);
}

/**
 * The breaches of `supersedes` lists alone: a list repeating a record or naming one of another
 * kind, and a record that several others supersede.
 */
function judgeSupersededLists(
  recordFiles: readonly PuniRecordFile[],
  supersessions: ReadonlyMap<string, readonly { key: SupersessionKey; target: string }[]>,
): PuniRuleBreach[] {
  const kinds = new Map(recordFiles.map(({ name, kind }) => [name, kind]));
  const successors = new Map<string, string[]>();
  const breaches: PuniRuleBreach[] = [];
  for (const { name: path, kind } of recordFiles) {
    const seen = new Set<string>();
    for (const { key, target } of supersessions.get(path) ?? []) {
      if (key !== 'supersedes') continue;
      if (seen.has(target)) {
        breaches.push({ path, message: `supersedes repeats ${target}` });
        continue;
      }
      seen.add(target);
      const other = kinds.get(target);
      if (other === undefined) continue;
      if (other !== kind) {
        breaches.push({
          path,
          about: [path, target],
          message: `supersedes ${target}, which is of kind ${other}, not ${kind}`,
        });
      }
      successors.set(target, [...(successors.get(target) ?? []), path]);
    }
  }
  for (const [path, newer] of successors) {
    if (newer.length < 2) continue;
    const message = `is superseded by ${newer.join(' and ')}; a record has one successor`;
    breaches.push({ path, message, about: [path, ...newer] });
  }
  return breaches;
}

/** Judges the supersession links, `supersedes` naming several records of one kind if `isList`. */
function judgeSupersessionLinks(reading: PuniRuleReading, isList: boolean): PuniRuleBreach[] {
  return judgeRecordFiles(reading, (recordFiles) => {
    const paths = recordFiles.map((file) => file.name);
    const supersessions = readSupersessions(reading, recordFiles, isList);
    const pairs = paths.flatMap((path) =>
      (supersessions.get(path) ?? []).flatMap(({ key, target }): PuniRuleBreach[] => {
        const finding = (message: string): PuniRuleBreach[] => [{ path, message }];
        if (target === path) return finding(`${key} names the record itself`);
        if (!paths.includes(target)) {
          return finding(`${key} ${target} is not a record in a kind directory`);
        }
        const answer = opposite[key];
        const answered = (supersessions.get(target) ?? []).some(
          (field) => field.key === answer && field.target === path,
        );
        const message = `${key} ${target}, which does not say ${answer}: ${path}`;
        return answered ? [] : [{ path, message, about: [path, target] }];
      }),
    );
    const cycles = findSupersessionCycles(supersessions).map((cycle) => ({
      path: cycle[0] ?? '.',
      about: cycle,
      message: `is in a supersession cycle: ${cycle.join(' → ')}`,
      remedy: 'break the cycle: a record supersedes only records older than itself',
    }));
    const lists = isList ? judgeSupersededLists(recordFiles, supersessions) : [];
    return [...pairs, ...lists, ...cycles];
  });
}

const supersessionRemedy =
  'make the newer record say supersedes and the older say superseded-by, each naming the other';

/**
 * Every `supersedes` and `superseded-by` names another existing record in a kind directory, the
 * named record answers with the opposite key naming this one, and no chain of supersessions
 * returns to where it started. {@link judgeSupersessionLists} replaces it.
 */
export const judgeSupersession: PuniRepositoryRule = {
  id: 'records.supersession',
  since: 1,
  until: supersedesListEpoch,
  remedy: supersessionRemedy,
  judge: (reading) => judgeSupersessionLinks(reading, false),
};

/**
 * {@link judgeSupersession}, where `supersedes` may name several records, comma-separated: each
 * once, of the superseding record's kind, and superseded by no other record.
 */
export const judgeSupersessionLists: PuniRepositoryRule = {
  id: 'records.supersession',
  since: supersedesListEpoch,
  remedy: `${supersessionRemedy}; a record supersedes records of its own kind and has one successor`,
  judge: (reading) => judgeSupersessionLinks(reading, true),
};
