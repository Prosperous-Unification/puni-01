/** A child sharing this terminal, running until it ends or is stopped. */
export interface PuniStartedSession {
  readonly kind: 'started';
  /**
   * Sends SIGTERM, then SIGKILL when the child has not ended within `graceMs`; resolves to what
   * `exited` resolves to.
   */
  stop(graceMs: number): Promise<number>;
  /** The exit code, or 128 plus the number of the signal that ended the child. */
  readonly exited: Promise<number>;
}

/** The program was not found, or the system refused to start it. */
export interface PuniUnstartedSession {
  readonly kind: 'unstarted';
  readonly reason: string;
}

export type PuniAttachedSession = PuniStartedSession | PuniUnstartedSession;

/**
 * While held, SIGINT, SIGTERM and SIGHUP do not end this process: the first is noted, so the holder
 * can stop what it started and clean up before it returns.
 */
export interface PuniSignalGuard {
  /** The first signal received, or `undefined` while none has been. */
  noted(): string | undefined;
  /** Resolves to the first signal received; never resolves when none is. */
  readonly whenNoted: Promise<string>;
  /** Removes the handlers, so each signal again does what it did before. Idempotent. */
  release(): void;
}

/**
 * What a command needs to run a long-lived child in this terminal and to clean up after it when the
 * person stops it: the child, the signals, the private files it is handed and the output it writes.
 * Every path is absolute: a relative one is refused before anything changes, `startAttached`'s `cwd`
 * as an unstarted session naming it.
 */
export interface PuniAttachedSessions {
  /** The child inherits stdin, stdout and stderr. */
  startAttached(argv: readonly string[], options: { readonly cwd: string }): PuniAttachedSession;
  guardSignals(): PuniSignalGuard;
  /** The absolute path of `tool` on `PATH`, or `undefined` when it is not there. */
  which(tool: string): string | undefined;
  /**
   * `XDG_RUNTIME_DIR` from `variables` when it is set and names a directory, since it is private to
   * the person and cleared at logout; else the system temporary directory.
   */
  temporaryBase(variables: Readonly<Record<string, string | undefined>>): string;
  /** A new directory under `base` of mode 0700, returned as its path. */
  makePrivateDirectory(base: string): string;
  /** Mode 0600 from creation, so no other user can read it at any moment; replaces what is there. */
  writePrivateFile(path: string, text: string): void;
  /** No error when the file is already absent. */
  removePrivateFile(path: string): void;
  /** With everything below it; no error when already absent. */
  removeDirectory(path: string): void;
  /** Written at once, not buffered, so it appears before a child attached to the terminal writes. */
  writeStdout(text: string): void;
  writeStderr(text: string): void;
}
