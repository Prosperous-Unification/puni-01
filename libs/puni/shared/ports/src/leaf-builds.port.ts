/**
 * A decision the leaf's agent made that the plan did not: what was asked, what it chose, whether
 * that goes against the plan's design, and the paths it bears on.
 */
export interface PuniUnplannedDecision {
  readonly question: string;
  readonly decision: string;
  readonly againstDesign: boolean;
  readonly touches: readonly string[];
}

/** A leaf's change as its agent left it in its worktree, before puni takes it. */
export interface PuniLeafCandidate {
  /** The commit the change was made from. */
  readonly base: string;
  /** The last commit of the change. */
  readonly commit: string;
  /** The commits of the change, oldest first. */
  readonly commits: readonly string[];
  /** Every path the change adds, changes or removes: both paths of a rename. */
  readonly paths: readonly string[];
  /** Each ref the round moved on a remote, though pushing was forbidden. */
  readonly pushes: readonly string[];
  /** The `Docs: none - reason` lines of its commit messages. */
  readonly docsNone: readonly string[];
  /** The decisions its agent made that the plan did not. */
  readonly points: readonly PuniUnplannedDecision[];
}

/**
 * How one run of a named test ended: it `passed`; it ran and `failed` on an assertion; or it is
 * `broken`, because it never ran (it did not load, a module was missing, or no test had its name),
 * and `why`. Only a failed run shows that the behaviour was missing.
 */
export type PuniTestRun =
  | { readonly kind: 'passed' }
  | { readonly kind: 'failed' }
  | { readonly kind: 'broken'; readonly why: string };
