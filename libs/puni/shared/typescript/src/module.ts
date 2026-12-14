import { DiBag } from 'di-bag';
import { createComponentDocs } from './component-docs.resource';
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

/** Apart from {@link typescriptModule}, whose users supply no file system and read no component. */
export const componentDocsModule = DiBag.createBuilder()
  .withServices({ typescriptCompiler: createTypescriptCompiler })
  .withServices({ componentDocs: createComponentDocs })
  .buildModule({
    exportedServiceKeys: ['componentDocs'],
    moduleLabel: 'puni-shared-typescript-component-docs',
  });
