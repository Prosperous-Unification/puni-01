import { posix } from 'node:path';
import { formatScalar, parseFrontMatter } from '@puni-monorepo/shared-checkout';
import { findCycles } from '@puni-monorepo/shared-graph';
import {
  describeSchema,
  isCalendarDate,
  isRecordKey,
  isReviewRecordKind,
  judgeStatusFields,
  judgeRecordValue,
  judgeReviewBody,
  listSuperseded,
  hasStatus,
  recordNameOf,
  optionalRecordKeys,
  recordStatusEpoch,
  readRecordBody,
  readRecordData,
  type PuniRecordDataSchemas,
  recordDataSchemas,
  type PuniRecordFile,
  recordKeyForms,
  recordNamePattern,
  requiredKeysAt,
  supersedesListEpoch,
} from '@puni-monorepo/shared-records';
import type { PuniRuleBreach, PuniRepositoryRule, PuniRuleReading } from '../finding';

function judgeRecordFiles(
  { files, records }: PuniRuleReading,
  judge: (recordFiles: readonly PuniRecordFile[]) => PuniRuleBreach[],
): PuniRuleBreach[] {
  return judge(records.list(files));
}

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

export const judgeRecordFrontMatter: PuniRepositoryRule = {
  id: 'records.front-matter',
  since: 1,
  until: recordStatusEpoch,
  remedy: 'correct the front matter as the message says',
  judge: (reading) => judgeFrontMatter(reading, recordStatusEpoch - 1),
};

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

export const judgeRecordData: PuniRepositoryRule = requireRecordData(recordDataSchemas);

const opposite = { supersedes: 'superseded-by', 'superseded-by': 'supersedes' } as const;

type SupersessionKey = keyof typeof opposite;

function isSupersessionKey(key: string): key is SupersessionKey {
  return Object.hasOwn(opposite, key);
}

/** Whether a record supersedes one record at most, as before rules epoch 6, or a list of them. */
type PuniSupersessionForm = 'one-each' | 'lists';

function readSupersessions(
  reading: PuniRuleReading,
  recordFiles: readonly PuniRecordFile[],
  form: PuniSupersessionForm,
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
          const targets =
            form === 'lists' && key === 'supersedes' ? listSuperseded(value) : [value];
          return targets.map((target) => ({ key, target: recordNameOf(posix.normalize(target)) }));
        }),
      ];
    }),
  );
}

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

function judgeSupersessionLinks(
  reading: PuniRuleReading,
  form: PuniSupersessionForm,
): PuniRuleBreach[] {
  return judgeRecordFiles(reading, (recordFiles) => {
    const paths = recordFiles.map((file) => file.name);
    const supersessions = readSupersessions(reading, recordFiles, form);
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
    const lists = form === 'lists' ? judgeSupersededLists(recordFiles, supersessions) : [];
    return [...pairs, ...lists, ...cycles];
  });
}

const supersessionRemedy =
  'make the newer record say supersedes and the older say superseded-by, each naming the other';

export const judgeSupersession: PuniRepositoryRule = {
  id: 'records.supersession',
  since: 1,
  until: supersedesListEpoch,
  remedy: supersessionRemedy,
  judge: (reading) => judgeSupersessionLinks(reading, 'one-each'),
};

export const judgeSupersessionLists: PuniRepositoryRule = {
  id: 'records.supersession',
  since: supersedesListEpoch,
  remedy: `${supersessionRemedy}; a record supersedes records of its own kind and has one successor`,
  judge: (reading) => judgeSupersessionLinks(reading, 'lists'),
};
