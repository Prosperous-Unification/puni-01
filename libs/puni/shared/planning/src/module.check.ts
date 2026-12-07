import { DiBag } from 'di-bag';
import type { PuniPlanningRequirements } from './contract';
import { planningModule } from './module';

declare const requirements: PuniPlanningRequirements;

DiBag.createBuilder()
  .withInstalledModules([planningModule])
  .withServices({ git: () => requirements.git })
  .verifyGraphAtCompileTime() satisfies void;
