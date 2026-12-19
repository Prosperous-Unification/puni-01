import { DiBag } from 'di-bag';
import { authClientModule } from './module';

DiBag.createBuilder()
  .withInstalledModules([authClientModule])
  .verifyGraphAtCompileTime() satisfies void;
