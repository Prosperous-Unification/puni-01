/**
 * The configuration of this host, kept apart from every repository: each named file read as JSON,
 * `undefined` when the host has none. A file that is not JSON is refused naming it.
 */
export interface PuniHostConfiguration {
  read(name: string): Promise<unknown>;
}

/** The variables this process runs with, read where puni must, never through the runtime itself. */
export interface PuniAmbientEnvironment {
  variables(): Readonly<Record<string, string>>;
}
