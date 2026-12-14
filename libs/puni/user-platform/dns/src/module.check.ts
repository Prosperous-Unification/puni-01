import { DiBag } from 'di-bag';
import { userPlatformDnsModule } from './module';

DiBag.createBuilder()
  .withInstalledModules([userPlatformDnsModule])
  .verifyGraphAtCompileTime() satisfies void;
