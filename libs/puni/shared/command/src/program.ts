import type { Parser } from '@optique/core';

export interface PuniCliProgram<Value> {
  readonly parser: Parser<'sync', Value>;
  readonly name: string;
  readonly version: string;
  /** One line on what the program is, at the head of its root help page. */
  readonly description?: string;
  /** What the root page calls the commands it lists, such as `role`; `command` when absent. */
  readonly rootCommandNoun?: string;
}
