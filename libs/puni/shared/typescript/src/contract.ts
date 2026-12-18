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
  /**
   * The names `props` refers to as types, by syntax: each type reference, `typeof` operand and
   * `extends` clause by its first name, such as React for `React.ReactNode`, in a template literal
   * type too; member names, string contents and the declaration's own type parameters are not
   * among them.
   */
  readonly propsTypeNames: readonly string[];
  /**
   * Those of `propsTypeNames` the module declares itself, which `props` alone cannot resolve; the
   * Props declarations of the module's components are not among them.
   */
  readonly propsLocalTypeNames: readonly string[];
  readonly examplesPath: string;
  /** In source order; the components of one module share them. */
  readonly exampleNames: readonly string[];
}

export interface PuniComponentDocsReader {
  /**
   * The `.tsx` module's exported components in source order, by syntax: a PascalCase function,
   * class, or constant holding a function or a `memo`, `forwardRef` or `lazy` call; other exports
   * skipped. `button.tsx`'s examples are `button.examples.tsx`'s named exports. Throws on the first
   * component lacking JSDoc, props or examples; a module without components needs none.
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
