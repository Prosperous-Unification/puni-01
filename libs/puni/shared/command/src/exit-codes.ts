import { lineBreak, type Message, text } from '@optique/core';

/**
 * Every exit code puni answers with, the one home for them; `puni --help` lists them. A code from
 * 10 up is one a script or an agent branches on; none passes 125, as the shell owns 126 and up. A
 * pass-through command answers its child's code instead.
 */
export const puniExitCodes = {
  done: { code: 0, means: 'done' },
  failed: { code: 1, means: 'a failed judgement or a defect, said with its fix on one error line' },
  refused: { code: 2, means: 'a misused command line or refused input' },
  crashed: { code: 3, means: 'an unexpected failure; its report names what happened' },
  notARepository: {
    code: 10,
    means: 'no puni.json at or above the working directory: run puni from a repository it governs',
  },
  checkoutMissing: {
    code: 11,
    means: 'a repository puni.json names, such as the records, is not checked out: clone it, rerun',
  },
  toolUnusable: {
    code: 12,
    means: 'a tool puni runs, such as ssh or a command in a worktree, could not start: install it',
  },
  remoteFailed: {
    code: 13,
    means: 'the WBS failed or refused a request: retry, or read the reason',
  },
} as const satisfies Record<string, { readonly code: number; readonly means: string }>;

type PuniExitCodeName = keyof typeof puniExitCodes;

/** A failure's tag to the code a command ended by it exits with. */
export type PuniFailureExitCodes = Readonly<Record<string, PuniExitCodeName>>;

/**
 * The code of the first failure along `caught` and its `cause` chain whose tag `codes` names, or
 * `failed`: a recognized failure without a code of its own.
 */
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

/** The exit codes as a help section, generated from {@link puniExitCodes}. */
export function exitCodesHelp(): Message {
  return [
    text('Exit codes:'),
    ...Object.values(puniExitCodes).flatMap(({ code, means }) => [
      lineBreak(),
      text(`  ${String(code).padStart(3)}  ${means}`),
    ]),
  ];
}
