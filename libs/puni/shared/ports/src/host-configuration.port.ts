export interface PuniHostConfiguration {
  read(name: string): Promise<unknown>;
}

export interface PuniAmbientEnvironment {
  variables(): Readonly<Record<string, string>>;
}
