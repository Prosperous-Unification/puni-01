/**
 * The modules a repository declares its workflows in, by absolute path. `declared` reads what the
 * module exports by default from its source, without running it; `load` runs the module.
 */
export interface WorkflowModules {
  /**
   * What the module's source exports by default, read without running it: an object literal,
   * given directly or through a `const` of the module, as plain data. A string, number or boolean
   * literal is its value, an object literal is read the same way, a function or method is a
   * function that throws when called, and any other value is left out. `undefined` when the
   * module exports no object literal by default.
   *
   * @throws what reading the file throws.
   */
  declared(path: string): unknown;
  /** What the module exports by default once run, or `undefined`; throws what running it throws. */
  load(path: string): unknown;
}
