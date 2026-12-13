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
