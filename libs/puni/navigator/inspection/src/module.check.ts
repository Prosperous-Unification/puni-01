import { DiBag } from 'di-bag';
import type { AnswersFileRequirements } from './answers-file.resource';
import type { InspectionRequirements } from './contract';
import { navigatorInspectionModule } from './module';

declare const requirements: AnswersFileRequirements &
  Pick<InspectionRequirements, 'checkoutRegistry'>;

DiBag.createBuilder()
  .withInstalledModules([navigatorInspectionModule])
  .withServices({
    fileSystem: () => requirements.fileSystem,
    checkoutRegistry: () => requirements.checkoutRegistry,
  })
  .verifyGraphAtCompileTime() satisfies void;
