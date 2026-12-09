import type { Message, Parser } from '@optique/core';

export interface PuniCliProgram<Value> {
  readonly parser: Parser<'sync', Value>;
  readonly name: string;
  readonly version: string;
  /** Shown under every help page, such as the exit codes. */
  readonly footer?: Message;
}
