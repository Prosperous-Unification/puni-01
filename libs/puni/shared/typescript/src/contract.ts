import type { PuniMissingTypes, PuniSourceReader } from '@puni-monorepo/shared-checkout';
import type { PuniFileSystem } from '@puni-monorepo/shared-ports';
import type ts from 'typescript';

export interface PuniTypescriptCompilerLoader {
  load(): typeof ts;
  globalDeclarationTexts(): readonly string[];
  repositoryDeclarations(root: string): PuniRepositoryDeclarations;
}

export interface PuniRepositoryDeclarations {
  readonly texts: readonly string[];
  readonly missing: readonly PuniMissingTypes[];
}

/** Read without running it: a function stands as one that throws when called; `undefined` without a default object literal. */
export interface PuniWorkflowDeclarationsReader {
  read(text: string): unknown;
}

interface PuniComponentDoc {
  readonly name: string;
  /** The component's JSDoc, tags included, without the comment's own marks. */
  readonly docText: string;
  /** The exported `<name>Props` as the module writes it, from `export` on, without its own JSDoc. */
  readonly props: string;
  readonly examplesPath: string;
  /** In source order; the components of one module share them. */
  readonly exampleNames: readonly string[];
}

export interface PuniComponentDocsReader {
  /**
   * In source order, the components the `.tsx` module declares and exports by name: judged by
   * syntax alone, a PascalCase function, class, or constant holding a function or a call of `memo`,
   * `forwardRef` or `lazy`. Any other export is left out. The examples of `button.tsx` are the
   * values `button.examples.tsx` beside it exports by name. Throws naming the first component
   * without JSDoc, props or examples; a module without components needs none.
   */
  componentsOf(modulePath: string): readonly PuniComponentDoc[];
}

/** What `typescriptModule` exports; the reader of components is in {@link PuniComponentDocsExports}. */
export interface PuniTypescriptExports {
  readonly typescriptSourceReaders: readonly PuniSourceReader[];
  readonly workflowDeclarations: PuniWorkflowDeclarationsReader;
}

/** What whoever installs `componentDocsModule` supplies. */
export interface PuniComponentDocsRequirements {
  readonly fileSystem: PuniFileSystem;
}

/** What `componentDocsModule` exports: the documentation of React components, read from their source. */
export interface PuniComponentDocsExports {
  readonly componentDocs: PuniComponentDocsReader;
}
