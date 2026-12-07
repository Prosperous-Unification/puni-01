import { DiBag } from 'di-bag';
import { createTypescriptSourceReaders } from './source-readers.resource';
import { createTypescriptCompiler } from './typescript-compiler.repository';
import { createWorkflowDeclarations } from './workflow-declarations.resource';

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
