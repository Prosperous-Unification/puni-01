import { DiBag } from 'di-bag';
import type { PuniFileSystem, PuniGit } from './contract';
import { checkoutModule } from './module';

declare const fileSystem: PuniFileSystem;
declare const git: PuniGit;

DiBag.createBuilder()
  .withInstalledModules([checkoutModule])
  .withServices({ fileSystem: () => fileSystem, git: () => git })
  .verifyGraphAtCompileTime() satisfies void;
