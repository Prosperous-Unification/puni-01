export interface PuniHostConfiguration {
  read(name: string): Promise<unknown>;
}

export interface PuniTomlParser {
  /** Undefined for text that is not TOML. */
  parse(text: string): unknown;
}

export interface PuniAmbientEnvironment {
  variables(): Readonly<Record<string, string>>;
}

/** puni's state directory on this host, where its host-wide locks and slots live. */
export interface PuniHostState {
  directory(): string;
}
