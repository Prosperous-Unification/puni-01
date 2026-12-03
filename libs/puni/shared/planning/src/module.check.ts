import { DiBag } from 'di-bag';
import type { PlanningRequirements } from './contract';
import { planningModule } from './module';

declare const requirements: PlanningRequirements;

DiBag.createBuilder()
  .withInstalledModules([planningModule])
  .withServices({ git: () => requirements.git })
  .verifyGraphAtCompileTime() satisfies void;
