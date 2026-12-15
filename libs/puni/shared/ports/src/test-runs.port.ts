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

interface PuniTestFile {
  readonly path: string;
  readonly content: string;
}

export interface PuniFailedTestCase {
  readonly name: string;
  readonly message: string;
  /** Only on the case a `case` selector names. */
  readonly named?: true;
  /** Given the request's `expect`: it is in the case's own diagnostic and its redacted `message`. */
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
  readonly expect?: string;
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
