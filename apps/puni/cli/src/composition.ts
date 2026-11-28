import { burokratAdrModule } from '@puni-monorepo/burokrat-adr';
import { burokratAssessModule } from '@puni-monorepo/burokrat-assess';
import { burokratCheckModule } from '@puni-monorepo/burokrat-check';
import { burokratRepoModule } from '@puni-monorepo/burokrat-repo';
import { burokratReviewModule } from '@puni-monorepo/burokrat-review';
import { burokratSkillsModule } from '@puni-monorepo/burokrat-skills';
import { burokratWikiModule } from '@puni-monorepo/burokrat-wiki';
import { dashOpsModule } from '@puni-monorepo/dash-ops';
import { dashResourcesModule } from '@puni-monorepo/dash-resources';
import { dashRunModule } from '@puni-monorepo/dash-run';
import { navigatorPlanModule } from '@puni-monorepo/navigator-plan';
import { navigatorResearchModule } from '@puni-monorepo/navigator-research';
import { nodeHostModule } from '@puni-monorepo/shared-adapters';
import {
  checkoutModule,
  type ProjectSource,
  type SourceReader,
} from '@puni-monorepo/shared-checkout';
import {
  type CommandCatalog,
  listCommands,
  type ProgramSource,
} from '@puni-monorepo/shared-command';
import { nxModule } from '@puni-monorepo/shared-nx';
import { typescriptModule } from '@puni-monorepo/shared-typescript';
import { recordsModule } from '@puni-monorepo/shared-records';
import { type Env, envOutsideCall, serviceModule } from '@puni-monorepo/shared-service';
import { type WorkflowCatalog, workflowModule } from '@puni-monorepo/shared-workflow';
import { workflowRunModule } from '@puni-monorepo/workflow-run';
import { DiBag } from 'di-bag';
import { puniProgram } from './root-parser';

/**
 * The one `puni` graph: every module, and the host services they require over this machine.
 * Resolution is lazy, so a run builds only the services of its command. The map reads a
 * repository's projects through `projectSources`, one project source per build tool puni knows:
 * Nx; the check reads source files through `sourceReaders`, the source readers puni knows: those
 * of TypeScript and JavaScript. The program source is the directory of this file, or of the bundle built from it, both
 * inside the checkout `puni` runs from, and the program's version. The env is a call's own: only
 * the child container a service call opens holds one.
 */
export const puniGraph = DiBag.createBuilder()
  .withInstalledModules([nodeHostModule])
  .withInstalledModules([
    checkoutModule,
    recordsModule,
    nxModule,
    typescriptModule,
    serviceModule,
    workflowModule,
  ])
  .withInstalledModules([
    navigatorPlanModule,
    navigatorResearchModule,
    dashOpsModule,
    dashRunModule,
    dashResourcesModule,
    burokratCheckModule,
    burokratWikiModule,
    burokratRepoModule,
    burokratAdrModule,
    burokratAssessModule,
    burokratReviewModule,
    burokratSkillsModule,
    workflowRunModule,
  ])
  .withServices({
    commandCatalog: (): CommandCatalog => ({ list: () => listCommands(puniProgram) }),
    projectSources: ({ nxProjectSource }: { nxProjectSource: ProjectSource }) => [nxProjectSource],
    sourceReaders: ({
      typescriptSourceReaders,
    }: {
      typescriptSourceReaders: readonly SourceReader[];
    }) => typescriptSourceReaders,
    programSource: (): ProgramSource => ({
      directory: import.meta.dir,
      version: puniProgram.version,
    }),
    serviceEnv: DiBag.providerWithLifetime({
      provider: envOutsideCall,
      lifetime: 'scoped:one-per-container',
    }),
    workflowCatalog: (): WorkflowCatalog => ({ list: () => [] }),
  });

/** A fresh container of {@link puniGraph}; its owner closes it. */
export function createPuniContainer() {
  return puniGraph.buildContainer();
}

/** A container of {@link puniGraph}. */
export type PuniContainer = ReturnType<typeof createPuniContainer>;

/** The container of one call in `container`: a child holding `env`, which its opener closes. */
export function openPuniCall(container: PuniContainer, env: Env) {
  return container.createChildContainer(['serviceEnv'], { serviceEnv: () => env });
}
