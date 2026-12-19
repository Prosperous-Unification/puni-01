import { type } from 'arktype';
import { posix } from 'node:path';

/** `commit` in the Git repository at `root`, the root its caller resolved, which holds it. */
export interface PuniTestSource {
  readonly root: string;
  readonly commit: string;
  /** A working-tree review's ref, replayed first and read as its digest; a path it holds is not new. */
  readonly snapshot?: { readonly ref: string; readonly digest: string };
}

/** A whole file, or the one case whose own unredacted JUnit title is `title`; paths normalized. */
export type PuniTestSelector =
  | { readonly kind: 'file'; readonly file: string }
  | { readonly kind: 'case'; readonly file: string; readonly title: string };

export interface PuniTestReference extends Pick<PuniTestRequest, 'expect' | 'expectedCase'> {
  readonly name: string;
}

export const isTestFile = (path: string): boolean => /\.test\.[cm]?[jt]sx?$/u.test(path);

/** The normalized touch for both merge authority and scheduling, or why it cannot bound work. */
export function repositoryPathOf(path: string): { path: string } | { problem: string } {
  if (path.trim() === '' || path.includes('\\') || path.includes('\0'))
    return { problem: 'use a nonblank repository-relative path with forward slashes' };
  if (posix.isAbsolute(path) || /^[a-z]:/iu.test(path))
    return { problem: `the path ${path} is absolute, not in the repository` };
  if (/[*?[\]]/u.test(path)) return { problem: `the path ${path} is a glob, not a path` };
  const normal = posix.normalize(path).replace(/\/+$/u, '');
  if (normal === '..' || normal.startsWith('../'))
    return { problem: `the path ${path} leaves the repository` };
  return { path: normal === '' ? '.' : normal };
}

export function testExpectationProblem(
  selector: { readonly kind: 'file' | 'case' },
  { expect, expectedCase }: Pick<PuniTestReference, 'expect' | 'expectedCase'>,
): string | undefined {
  if (expect?.trim() === '') return 'expect must give a nonblank assertion or diagnostic';
  if (selector.kind === 'file' && expect !== undefined && !expectedCase?.trim())
    return 'expectedCase must name the exact case producing the file expectation';
  if (expectedCase !== undefined && (selector.kind === 'case' || expect === undefined))
    return 'expectedCase belongs only on a whole-file selector with an expect';
  return undefined;
}

const filedReference = type('string.json.parse').to({
  '+': 'reject',
  name: 'string',
  'expect?': 'string',
  'expectedCase?': 'string',
});

/** Decode the qualified name stored in a form-2 test. Plain names retain their exact text. */
export function testReferenceOf(
  test: PuniTestReference,
): PuniTestReference | { readonly problem: string } {
  const prefix = 'expect> ';
  if (!test.name.startsWith(prefix)) return test;
  if (test.expect !== undefined || test.expectedCase !== undefined)
    return { problem: 'name must declare the expectation only once' };
  const reference = filedReference(test.name.slice(prefix.length));
  if (reference instanceof type.errors || reference.expect === undefined)
    return { problem: 'expect must give the base diagnostic for the filed selector' };
  return reference;
}

/** The first literal separator ends the path. The remainder is an exact Bun case title. */
export function testSelectorOf(
  reference: PuniTestReference,
): PuniTestSelector | { readonly problem: string } {
  const { name } = reference;
  const at = name.indexOf(' > ');
  const path = at < 0 ? name : name.slice(0, at);
  const title = name.slice(at + 3);
  if (path.includes('>') || path.trim() !== path || (at >= 0 && !title.trim()))
    return { problem: 'name must be PATH or PATH > TITLE with a nonblank exact title' };
  const normalized = repositoryPathOf(path);
  if ('problem' in normalized)
    return { problem: `name: ${normalized.problem}. Give a repository-relative test path` };
  if (!isTestFile(path))
    return { problem: 'name must give a supported .test file or PATH > TITLE' };
  const file = normalized.path;
  const selector =
    at < 0 ? { kind: 'file' as const, file } : { kind: 'case' as const, file, title };
  const problem = testExpectationProblem(selector, reference);
  return problem === undefined ? selector : { problem };
}

interface PuniTestFile {
  readonly path: string;
  readonly content: string;
}

export interface PuniFailedTestCase {
  readonly name: string;
  readonly message: string;
  /** Only on the unique case named by the selector or by expectedCase. */
  readonly named?: true;
  /** True when this named case's own diagnostic and its scrubbed message both contain the requested text. */
  readonly matched?: boolean;
}

/** Redacted; `failed` lists every failing case the run selected, the named one first. */
export type PuniTestOutcome =
  | { readonly kind: 'passed' }
  | {
      readonly kind: 'failed';
      readonly cases: readonly [PuniFailedTestCase, ...PuniFailedTestCase[]];
    }
  | { readonly kind: 'broken'; readonly why: string };

export interface PuniTestRequest {
  readonly source: PuniTestSource;
  readonly selector: PuniTestSelector;
  readonly files: readonly PuniTestFile[];
  /** Literal text required in the exact case's JUnit failure, before and after scrubbing.
   * An error reported outside a case cannot match. Bun can attribute a per-case hook to its case.
   */
  readonly expect?: string;
  /** For a whole-file expectation, the unique exact case that must run on both sides. */
  readonly expectedCase?: string;
}

export interface PuniAcceptedTestFile {
  readonly sent: string;
  readonly path: string;
}

export interface PuniNewTestFiles {
  readonly problems: readonly string[];
  readonly accepted: readonly PuniAcceptedTestFile[];
}

/** A detached worktree of `source` in its own temporary directory, its snapshot replayed. */
export interface PuniScratch {
  readonly source: PuniTestSource;
  readonly directory: string;
  /** The reviewed tree's id, read in the source root once, after any replay. */
  readonly tree: string;
}

/**
 * A scratch path differing from its reviewed tree, per Git (rename = deletion + addition). `path`
 * is strict UTF-8, BOM kept; else `unrepresentable`, bad bytes and backslash as \xHH, matching no
 * proof file. Added `mode` is Git's (`120000` symlink, `160000` nested repo); `content`: exact blob
 * bytes in base64, unredacted, or a nested repo's commit. Ignored files and the `node_modules` link
 * are no difference, so cannot reach a proof; an unsandboxed handed-out round can write via that
 * link into deps proof runs load: it relies on its recipient.
 */
export type PuniTreeDifference = (
  | {
      readonly kind: 'added';
      readonly path: string;
      readonly mode: string;
      readonly content: string;
    }
  | {
      readonly kind: 'changed';
      readonly path: string;
      readonly contentChanged: boolean;
      readonly modeChanged: boolean;
    }
  | { readonly kind: 'deleted'; readonly path: string }
) & { readonly unrepresentable?: true };

/** The one home of running a test at a commit, shared by leaf builds and code reviews. */
export interface PuniTestRuns {
  run(request: PuniTestRequest): Promise<PuniTestOutcome>;
  /** Prepared as for a run, which is a scratch opened, tested in and closed; its opener closes it. */
  openScratch(source: PuniTestSource): Promise<PuniScratch>;
  differences(scratch: PuniScratch): Promise<readonly PuniTreeDifference[]>;
  closeScratch(scratch: PuniScratch): Promise<void>;
  newTestFiles(source: PuniTestSource, paths: readonly string[]): Promise<PuniNewTestFiles>;
}
