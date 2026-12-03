import { DiBag } from 'di-bag';
import { navigatorIntentModule } from './module';

DiBag.createBuilder()
  .withInstalledModules([navigatorIntentModule])
  .verifyGraphAtCompileTime() satisfies void;
