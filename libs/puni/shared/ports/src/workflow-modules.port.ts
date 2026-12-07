/**
 * The modules a repository declares its workflows in, loaded by absolute path: `load` answers what
 * the module exports by default, or `undefined`, and throws what loading it throws.
 */
export interface PuniWorkflowModules {
  load(path: string): unknown;
}
