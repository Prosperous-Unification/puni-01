import { DiBag } from 'di-bag';
import { createTypescriptSourceReaders } from './source-readers.resource';
import { createTypescriptCompiler } from './typescript-compiler.repository';
import { createWorkflowDeclarations } from './workflow-declarations.resource';

/**
 * The TypeScript and JavaScript source readers, and the reader of what a workflow module
 * declares, over the compiler this puni depends on, which they load only when they first read a
 * file; they need nothing from their host.
 */
export const typescriptModule = DiBag.createBuilder()
  .withServices({ typescriptCompiler: createTypescriptCompiler })
  .withServices({
    typescriptSourceReaders: createTypescriptSourceReaders,
    workflowDeclarations: createWorkflowDeclarations,
  })
  .buildModule({
    exportedServiceKeys: ['typescriptSourceReaders', 'workflowDeclarations'],
    moduleLabel: 'puni-shared-typescript',
  });
