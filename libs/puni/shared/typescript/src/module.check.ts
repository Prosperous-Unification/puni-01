import { DiBag } from 'di-bag';
import type { PuniComponentDocsRequirements } from './contract';
import { componentDocsModule, typescriptModule } from './module';

declare const requirements: PuniComponentDocsRequirements;

DiBag.createBuilder()
  .withInstalledModules([typescriptModule])
  .verifyGraphAtCompileTime() satisfies void;

DiBag.createBuilder()
  .withInstalledModules([typescriptModule, componentDocsModule])
  .withServices({ fileSystem: () => requirements.fileSystem })
  .verifyGraphAtCompileTime() satisfies void;
