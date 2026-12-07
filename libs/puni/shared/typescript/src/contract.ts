import type { PuniMissingTypes, PuniSourceReader } from '@puni-monorepo/shared-checkout';
import type ts from 'typescript';

/**
 * The TypeScript compiler, loaded when first asked for: its module, and the texts of the global
 * declarations a file may name without importing them.
 */
export interface PuniTypescriptCompilerLoader {
  /** The compiler's module, the same one on every call. */
  load(): typeof ts;
  /** The texts of the global declaration files puni installs, the same ones on every call. */
  globalDeclarationTexts(): readonly string[];
  /**
   * The global declarations the repository at the absolute directory `root` installs, read once
   * per root (see {@link PuniRepositoryDeclarations}).
   */
  repositoryDeclarations(root: string): PuniRepositoryDeclarations;
}

/**
 * What a repository installs for every file to use: the texts of each package of its
 * `node_modules/@types`, of each package its root `tsconfig.json` or `tsconfig.base.json`
 * lists in `compilerOptions.types` (by its relative `extends` chain), and of every declaration
 * file their references reach; and each listed package its `node_modules` does not hold.
 */
export interface PuniRepositoryDeclarations {
  readonly texts: readonly string[];
  readonly missing: readonly PuniMissingTypes[];
}

/**
 * What a workflow module's text exports by default, read without running it: an object literal,
 * given directly or through a `const` of the module, as plain data. A string, number or boolean
 * literal is its value, an object literal is read the same way, a function or method is a
 * function that throws when called, and any other value is left out. `undefined` when the text
 * exports no object literal by default.
 */
export interface PuniWorkflowDeclarationsReader {
  read(text: string): unknown;
}

/**
 * What the TypeScript module exports: the source readers of TypeScript and JavaScript, one per
 * way the compiler parses a file, and the reader of what a workflow module declares.
 */
export interface PuniTypescriptExports {
  readonly typescriptSourceReaders: readonly PuniSourceReader[];
  readonly workflowDeclarations: PuniWorkflowDeclarationsReader;
}
