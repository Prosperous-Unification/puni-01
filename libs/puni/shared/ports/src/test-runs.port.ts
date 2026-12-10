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

/** The one home of running a test at a commit, shared by leaf builds and code reviews. */
export interface PuniTestRuns {
  run(request: PuniTestRequest): Promise<PuniTestOutcome>;
  /** Refuses each path, named as sent and normalized, that is no new test file at `source`. */
  newTestFiles(source: PuniTestSource, paths: readonly string[]): Promise<PuniNewTestFiles>;
}
