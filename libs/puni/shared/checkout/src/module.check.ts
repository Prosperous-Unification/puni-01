import { DiBag } from 'di-bag';
import type { PuniFileSystem, PuniGit } from './contract';
import { checkoutModule, repositoryPairsModule } from './module';

declare const fileSystem: PuniFileSystem;
declare const git: PuniGit;

DiBag.createBuilder()
  .withInstalledModules([checkoutModule, repositoryPairsModule])
  .withServices({ fileSystem: () => fileSystem, git: () => git })
  .verifyGraphAtCompileTime() satisfies void;
