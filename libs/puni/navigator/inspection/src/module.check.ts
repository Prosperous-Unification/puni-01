import { DiBag } from 'di-bag';
import type { AnswersFileRequirements } from './answers-file.resource';
import { navigatorInspectionModule } from './module';

declare const requirements: AnswersFileRequirements;

DiBag.createBuilder()
  .withInstalledModules([navigatorInspectionModule])
  .withServices({ fileSystem: () => requirements.fileSystem })
  .verifyGraphAtCompileTime() satisfies void;
