/** Bundled at build time, so `puni` works the same wherever installed; nothing is read from disk. */
export interface PuniProgramBuildFacts {
  readonly version: string;
  readonly agents: string;
  readonly owner: string;
}
