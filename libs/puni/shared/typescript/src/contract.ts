import type { PuniMissingTypes, PuniSourceReader } from '@puni-monorepo/shared-checkout';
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

export interface PuniTypescriptExports {
  readonly typescriptSourceReaders: readonly PuniSourceReader[];
  readonly workflowDeclarations: PuniWorkflowDeclarationsReader;
}
