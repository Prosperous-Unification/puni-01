import { posix } from 'node:path';
import { type CheckoutEntry, compareBytes, parseFrontMatter } from '@puni-monorepo/shared-checkout';
import {
  describeSchema,
  groupDirectoriesAt,
  isCalendarDate,
  isRecordKey,
  isReviewRecordKind,
  judgeRecordValue,
  judgeReviewBody,
  listSuperseded,
  planningKindsEpoch,
  readRecordBody,
  readRecordData,
  type RecordDataSchemas,
  recordDataSchemas,
  type RecordFile,
  recordKeyForms,
  recordNamePattern,
  recordsTopLevel,
  requiredRecordKeys,
  supersedesListEpoch,
} from '@puni-monorepo/shared-records';
import type { Breach, Rule, RuleReading } from '../finding';

/** Runs `judge` over the visible record files. */
function judgeRecordFiles(
  { files, records }: RuleReading,
  judge: (recordFiles: readonly RecordFile[]) => Breach[],
): Breach[] {
  return judge(records.list(files));
}

/**
 * The records layout, over the paths git shows: only the names in {@link recordsTopLevel} at the
 * top level, only kind directories in `nav/` and `bur/`, and only regular files directly in a
 * kind directory. `dash/` is not inspected. Ignored files and empty directories are invisible.
 * Its kind directories are those before {@link judgePlanningLayout} starts.
 */
export const judgeRecordsLayout: Rule = {
  id: 'records.layout',
  since: 1,
  remedy: 'move or remove it; the records AGENTS.md says where each kind of record goes',
  judge: ({ files }) => judgeLayout(files.listVisibleEntries(), planningKindsEpoch - 1),
};

/**
 * {@link judgeRecordsLayout} with the kind directories of inspections and intents. No rule set lists
 * it, as none lists {@link judgeRecordData}; listing it also ends {@link judgeRecordsLayout} at its
 * epoch.
 */
export const judgePlanningLayout: Rule = {
  ...judgeRecordsLayout,
  since: planningKindsEpoch,
  judge: ({ files }) => judgeLayout(files.listVisibleEntries(), planningKindsEpoch),
};

function judgeLayout(entries: readonly CheckoutEntry[], rules: number): Breach[] {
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
    if (rest.length > 1) found.set(`${top}/${inner}/${rest[0] ?? ''}`, message);
    else if (kind !== 'file') found.set(path, message);
  }
  return [...found]
    .sort(([left], [right]) => compareBytes(left, right))
    .map(([path, message]) => ({ path, message }));
}

/** Every record file is named `YYYY-MM-DD-<slug>.md` with a real calendar date. */
export const judgeRecordNames: Rule = {
  id: 'records.name',
  since: 1,
  remedy: 'rename it YYYY-MM-DD-<slug>.md with git mv, and keep its date key equal to that day',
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
 * {@link requiredRecordKeys}, optionally those of the optional record keys, each in its form. A
 * file without front matter gets one finding that states the whole schema.
 */
export const judgeRecordFrontMatter: Rule = {
  id: 'records.front-matter',
  since: 1,
  remedy: 'correct the front matter as the message says',
  judge: judgeFrontMatter,
};

function judgeFrontMatter(reading: RuleReading): Breach[] {
  const { files, records } = reading;
  return judgeRecordFiles(reading, (recordFiles) =>
    recordFiles.flatMap((file) => {
      const frontMatter = records.readFrontMatter(files, file.path);
      const finding = (message: string): Breach => ({ path: file.path, message });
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
      const findings: Breach[] = [];
      const seen = new Set<string>();
      for (const { key, value } of frontMatter.fields) {
        if (seen.has(key)) findings.push(finding(`repeats the key ${key}; each key appears once`));
        seen.add(key);
        if (!isRecordKey(key)) {
          const allowed = Object.keys(recordKeyForms).join(', ');
          findings.push(finding(`has the unknown key ${key}; the keys are ${allowed}`));
          continue;
        }
        const problem = judgeRecordValue(file, key, value);
        if (problem !== undefined) {
          findings.push(finding(`${key} ${problem}; expected ${recordKeyForms[key]}`));
        }
      }
      for (const [key, form] of Object.entries(requiredRecordKeys)) {
        if (!seen.has(key)) findings.push(finding(`has no ${key}; expected ${form}`));
      }
      return findings;
    }),
  );
}

/** Findings and assessment reviews hold a structured review body with consistent runs and scores. */
export const judgeReviewRecords: Rule = {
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
export function requireRecordData(schemas: RecordDataSchemas): Rule {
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

/**
 * {@link requireRecordData} over the schemas `puni` knows. No rule set lists it: listing a rule of
 * epoch 6 makes that epoch the latest, which `repo upgrade` and `init-repo` pin, so the
 * rules of epoch 6 are listed together: this one, {@link judgePlanningLayout} and
 * {@link judgeSupersessionLists}.
 */
export const judgeRecordData: Rule = requireRecordData(recordDataSchemas);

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
  reading: RuleReading,
  paths: readonly string[],
  isList: boolean,
): Map<string, { readonly key: SupersessionKey; readonly target: string }[]> {
  const { files, records } = reading;
  return new Map(
    paths.map((path) => {
      const frontMatter = records.readFrontMatter(files, path);
      const fields = 'fields' in frontMatter ? frontMatter.fields : [];
      return [
        path,
        fields.flatMap(({ key, value }) => {
          if (!isSupersessionKey(key)) return [];
          const targets = isList && key === 'supersedes' ? listSuperseded(value) : [value];
          return targets.map((target) => ({ key, target: posix.normalize(target) }));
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
): string[][] {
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
  return stronglyConnectedComponents(older)
    .filter((component) => component.length > 1)
    .map((component) => component.sort(compareBytes))
    .sort((left, right) => compareBytes(left[0] ?? '', right[0] ?? ''));
}

/**
 * The strongly connected components of the graph `edges` holds, each vertex's successors by vertex,
 * by Tarjan's algorithm without recursion, so a records repository of any size cannot exhaust the
 * stack. A vertex on no cycle is a component of its own.
 */
function stronglyConnectedComponents(edges: ReadonlyMap<string, ReadonlySet<string>>): string[][] {
  const index = new Map<string, number>();
  const lowLink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const components: string[][] = [];
  let next = 0;
  for (const root of edges.keys()) {
    if (index.has(root)) continue;
    const frames: { vertex: string; successors: Iterator<string> }[] = [];
    const visit = (vertex: string) => {
      index.set(vertex, next);
      lowLink.set(vertex, next);
      next += 1;
      stack.push(vertex);
      onStack.add(vertex);
      frames.push({ vertex, successors: (edges.get(vertex) ?? new Set<string>()).values() });
    };
    visit(root);
    while (frames.length > 0) {
      const frame = frames[frames.length - 1];
      if (frame === undefined) break;
      const step = frame.successors.next();
      if (step.done !== true) {
        const successor = step.value;
        if (!index.has(successor)) visit(successor);
        else if (onStack.has(successor)) {
          lowLink.set(
            frame.vertex,
            Math.min(lowLink.get(frame.vertex) ?? 0, index.get(successor) ?? 0),
          );
        }
        continue;
      }
      frames.pop();
      const parent = frames[frames.length - 1];
      if (parent !== undefined) {
        lowLink.set(
          parent.vertex,
          Math.min(lowLink.get(parent.vertex) ?? 0, lowLink.get(frame.vertex) ?? 0),
        );
      }
      if (lowLink.get(frame.vertex) === index.get(frame.vertex)) {
        const component: string[] = [];
        let member: string | undefined;
        do {
          member = stack.pop();
          if (member === undefined) break;
          onStack.delete(member);
          component.push(member);
        } while (member !== frame.vertex);
        components.push(component);
      }
    }
  }
  return components;
}

/**
 * The breaches of `supersedes` lists alone: a list repeating a record or naming one of another
 * kind, and a record that several others supersede.
 */
function judgeSupersededLists(
  recordFiles: readonly RecordFile[],
  supersessions: ReadonlyMap<string, readonly { key: SupersessionKey; target: string }[]>,
): Breach[] {
  const kinds = new Map(recordFiles.map(({ path, kind }) => [path, kind]));
  const successors = new Map<string, string[]>();
  const breaches: Breach[] = [];
  for (const { path, kind } of recordFiles) {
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
function judgeSupersessionLinks(reading: RuleReading, isList: boolean): Breach[] {
  return judgeRecordFiles(reading, (recordFiles) => {
    const paths = recordFiles.map((file) => file.path);
    const supersessions = readSupersessions(reading, paths, isList);
    const pairs = paths.flatMap((path) =>
      (supersessions.get(path) ?? []).flatMap(({ key, target }): Breach[] => {
        const finding = (message: string): Breach[] => [{ path, message }];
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
 * returns to where it started.
 */
export const judgeSupersession: Rule = {
  id: 'records.supersession',
  since: 1,
  remedy: supersessionRemedy,
  judge: (reading) => judgeSupersessionLinks(reading, false),
};

/**
 * {@link judgeSupersession}, where `supersedes` may name several records, comma-separated: each
 * once, of the superseding record's kind, and superseded by no other record. No rule set lists it,
 * as none lists {@link judgeRecordData}; listing it also ends {@link judgeSupersession} at its
 * epoch.
 */
export const judgeSupersessionLists: Rule = {
  id: 'records.supersession',
  since: supersedesListEpoch,
  remedy: `${supersessionRemedy}; a record supersedes records of its own kind and has one successor`,
  judge: (reading) => judgeSupersessionLinks(reading, true),
};
