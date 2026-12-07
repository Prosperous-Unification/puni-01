/**
 * What the running `puni` program carries of the repository it was built from, so it works the
 * same wherever it is installed: its version, the `AGENTS.md` whose rules section a repository it
 * sets up or upgrades gets, and the GitHub owner a new repository pair defaults to. The app
 * supplies it, bundled at build time; nothing of it is read from disk at run time.
 */
export interface PuniProgramBuildFacts {
  /** The program's version, as `puni --version` prints it. */
  readonly version: string;
  /** The text of the `AGENTS.md` the program ships. */
  readonly agents: string;
  /** The owner of the GitHub repository the program was built from. */
  readonly owner: string;
}
