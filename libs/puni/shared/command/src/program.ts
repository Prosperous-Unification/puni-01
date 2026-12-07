import type { Parser } from '@optique/core';

export interface PuniCliProgram<Value> {
  readonly parser: Parser<'sync', Value>;
  readonly name: string;
  readonly version: string;
}
