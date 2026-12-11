import { type codeFindReplySchema, proofEligibilityProblem } from '@puni-monorepo/shared-points';
import type { PuniReplyStamp, PuniTestRuns } from '@puni-monorepo/shared-workflow';
import { PuniRunStateMissing } from './failures';

// A review's test source: the commit at its root, and a working-tree review's snapshot.
export type PuniReviewTestSource = Parameters<PuniTestRuns['openScratch']>[0];

type PuniDifference = NonNullable<PuniReplyStamp['differences']>[number];

type PuniFinderTest = NonNullable<
  NonNullable<(typeof codeFindReplySchema.infer)['candidates'][number]['proof']>['tests']
>[number];

interface PuniCodeFindProblem {
  readonly code: 'proof' | 'scratch';
  readonly reason: string;
}

// Git's modes of a regular file, the only kind a proof's replay writes.
const regularModes = new Set(['100644', '100755']);

const caseSeparator = ' > ';

// The `file > title` a test's name selects, or why it names no single case.
function caseOf(name: string): { readonly file: string } | { readonly problem: string } {
  const at = name.indexOf(caseSeparator);
  const file = at < 0 ? '' : name.slice(0, at);
  const title = at < 0 ? '' : name.slice(at + caseSeparator.length);
  if (file.trim() === '' || title.trim() === '') {
    return { problem: `the test "${name}" names no case; name it as file > title` };
  }
  return { file };
}

// Each test's files by the path newTestFiles normalized, or why one is no new test file of its own.
async function proofFilesOf(
  tests: readonly PuniFinderTest[],
  testRuns: Pick<PuniTestRuns, 'newTestFiles'>,
  source: PuniReviewTestSource,
): Promise<{ readonly files: ReadonlyMap<string, string> } | { readonly problem: string }> {
  const files = new Map<string, string>();
  for (const { name, files: sent } of tests) {
    const selected = caseOf(name);
    if ('problem' in selected) return selected;
    const fresh = await testRuns.newTestFiles(
      source,
      sent.map(({ path }) => path),
    );
    if (fresh.problems.length > 0) {
      return { problem: `the test "${name}" cannot be proven: ${fresh.problems.join('; ')}` };
    }
    const named = await testRuns.newTestFiles(source, [selected.file]);
    const file = named.accepted[0]?.path;
    if (file === undefined || !fresh.accepted.some(({ path }) => path === file)) {
      return {
        problem: `the test "${name}" selects ${selected.file}, which is not among its files`,
      };
    }
    for (const [index, { path }] of fresh.accepted.entries()) {
      const content = sent[index]?.content ?? '';
      const earlier = files.get(path);
      if (earlier !== undefined && earlier !== content) {
        return { problem: `two tests give the proof file ${path} different contents` };
      }
      files.set(path, content);
    }
  }
  return { files };
}

function kindOfMode(mode: string): string {
  if (mode === '120000') return 'a symlink';
  if (mode === '160000') return 'a nested repository';
  return `mode ${mode}`;
}

// Why `difference` is not one of `files` as replay writes it, regular and byte for byte.
function differenceProblem(
  difference: PuniDifference,
  files: ReadonlyMap<string, string>,
): string | undefined {
  const { path } = difference;
  if (difference.unrepresentable === true) {
    return `the round's scratch has ${difference.kind} ${path}, whose path is not UTF-8, so it is no proof file`;
  }
  if (difference.kind !== 'added') {
    return `the round's scratch has ${difference.kind} ${path}; a finder writes its proof files and changes no other file`;
  }
  const content = files.get(path);
  if (content === undefined) {
    return `the round's scratch adds ${path}, which is no proof file; a finder writes its proof files and no other file`;
  }
  if (!regularModes.has(difference.mode)) {
    return `the round's scratch adds ${path} as ${kindOfMode(difference.mode)}, not the regular file its proof replays`;
  }
  const bytes = Buffer.from(difference.content, 'base64');
  return bytes.equals(Buffer.from(content, 'utf8'))
    ? undefined
    : `the round's scratch adds ${path} with other bytes than its proof file's content`;
}

/** Refuses a reply unless its scratch adds exactly its proof files, as regular files of their exact UTF-8 bytes at the paths newTestFiles normalized. */
export async function codeFindProblem(
  { candidates }: typeof codeFindReplySchema.infer,
  testRuns: Pick<PuniTestRuns, 'newTestFiles'>,
  source: PuniReviewTestSource,
  { differences }: Pick<PuniReplyStamp, 'differences'>,
): Promise<PuniCodeFindProblem | undefined> {
  const eligibility = candidates.map(proofEligibilityProblem).find((each) => each !== undefined);
  if (eligibility !== undefined) return { code: 'proof', reason: eligibility };
  const tests = candidates.flatMap(({ proof }) => proof?.tests ?? []);
  const proven = await proofFilesOf(tests, testRuns, source);
  if ('problem' in proven) return { code: 'proof', reason: proven.problem };
  if (differences === undefined) {
    throw new PuniRunStateMissing({
      details: {
        reason:
          "the find-code reply was judged with no scratch differences, so its proof files cannot be checked; judge it through puni's engine",
      },
    });
  }
  const extra = differences
    .map((difference) => differenceProblem(difference, proven.files))
    .find((each) => each !== undefined);
  if (extra !== undefined) return { code: 'scratch', reason: extra };
  const added = new Set(differences.map(({ path }) => path));
  const missing = [...proven.files.keys()].find((path) => !added.has(path));
  return missing === undefined
    ? undefined
    : {
        code: 'scratch',
        reason: `the round's scratch lacks the proof file ${missing}; write each proof file there and run it`,
      };
}
