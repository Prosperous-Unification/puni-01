/**
 * Every exit code puni answers with, in one home; the help topic exit-codes lists them, and every help page sums them up by `short`. Scripts and agents
 * branch on 10 up; none passes 125: the shell owns 126 up. Pass-throughs answer their child's.
 */
export const puniExitCodes = {
  done: { code: 0, short: 'done', means: 'done' },
  failed: {
    code: 1,
    short: 'failed',
    means: 'a failed judgement or a defect, said with its fix on one error line',
  },
  refused: { code: 2, short: 'refused', means: 'a misused command line or refused input' },
  crashed: {
    code: 3,
    short: 'unexpected',
    means: 'an unexpected failure; its report names what happened',
  },
  notARepository: {
    code: 10,
    short: 'no puni.json',
    means: 'no puni.json at or above the working directory: run puni from a repository it governs',
  },
  checkoutMissing: {
    code: 11,
    short: 'not checked out',
    means: 'a repository puni.json names, such as the records, is not checked out: clone it, rerun',
  },
  toolUnusable: {
    code: 12,
    short: 'tool missing',
    means: 'a tool puni runs, such as ssh or a command in a worktree, could not start: install it',
  },
  remoteFailed: {
    code: 13,
    short: 'WBS failed',
    means: 'the WBS failed or refused a request: retry, or read the reason',
  },
} as const satisfies Record<
  string,
  { readonly code: number; readonly short: string; readonly means: string }
>;

type PuniExitCodeName = keyof typeof puniExitCodes;

/** A failure's tag to the code a command ended by it exits with. */
export type PuniFailureExitCodes = Readonly<Record<string, PuniExitCodeName>>;

/** First code `codes` gives a tag on `caught`'s `cause` chain; a failure with none: `failed`. */
export function exitCodeOf(caught: unknown, codes: PuniFailureExitCodes): number {
  let at: unknown = caught;
  for (let depth = 0; depth < 16 && typeof at === 'object' && at !== null; depth += 1) {
    const tag: unknown = '_tag' in at ? at._tag : undefined;
    const name = typeof tag === 'string' ? codes[tag] : undefined;
    if (name !== undefined) return puniExitCodes[name].code;
    at = 'cause' in at ? at.cause : undefined;
  }
  return puniExitCodes.failed.code;
}
