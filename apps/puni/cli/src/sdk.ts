import {
  type CallContainer,
  callService,
  type Env,
  type Service,
  type ServiceCall,
  type ServiceResult,
} from '@puni-monorepo/shared-service';
import { createPuniContainer, openPuniCall, type PuniContainer } from './composition';
import type { CommandExports } from './main';
import { puniProgram } from './root-parser';

/** One SDK call: the service's bag in, its output and the call's meta out. */
export type SdkCall<Input, Output> = (call: ServiceCall<Input>) => Promise<ServiceResult<Output>>;

/**
 * The `puni.*` SDK over `container`: one function per leaf command at the command's path, so
 * `puni burokrat repo init` is `burokrat.repo.init`. Each call opens a call container holding its
 * env, runs the leaf's service, closes the container, and answers `{ output, meta }`; output is
 * data, never printed text, and a service's failure is thrown as its named exception.
 */
export function createPuniSdk(container: PuniContainer) {
  const host = {
    openCall: (env: Env): CallContainer<CommandExports> => openPuniCall(container, env),
    clock: container.resolve('clock'),
    puniVersion: puniProgram.version,
  };
  const bind =
    <Input, Output>(
      select: (call: CallContainer<CommandExports>) => Service<Input, Output>,
    ): SdkCall<Input, Output> =>
    (call) =>
      callService(host, select, call);
  return {
    navigator: {
      plan: { add: bind((call) => call.resolve('navigatorPlanAddService')) },
      research: { add: bind((call) => call.resolve('navigatorResearchAddService')) },
    },
    dash: {
      ops: {
        ssh: bind((call) => call.resolve('dashOpsSshService')),
        k3s: bind((call) => call.resolve('dashOpsK3sService')),
      },
      run: { log: bind((call) => call.resolve('dashRunLogService')) },
      resources: {
        create: bind((call) => call.resolve('dashResourcesCreateService')),
        list: bind((call) => call.resolve('dashResourcesListService')),
        exec: bind((call) => call.resolve('dashResourcesExecService')),
        remove: bind((call) => call.resolve('dashResourcesRemoveService')),
      },
    },
    burokrat: {
      check: bind((call) => call.resolve('burokratCheckService')),
      wiki: { map: bind((call) => call.resolve('burokratWikiMapService')) },
      repo: {
        init: bind((call) => call.resolve('burokratRepoInitService')),
        upgrade: bind((call) => call.resolve('burokratRepoUpgradeService')),
      },
      adr: { add: bind((call) => call.resolve('burokratAdrAddService')) },
      assess: {
        templates: bind((call) => call.resolve('burokratAssessTemplatesService')),
        outcomes: bind((call) => call.resolve('burokratAssessOutcomesService')),
      },
      skills: { install: bind((call) => call.resolve('burokratSkillsInstallService')) },
      review: {
        start: bind((call) => call.resolve('burokratReviewStartService')),
        next: bind((call) => call.resolve('burokratReviewNextService')),
        submit: bind((call) => call.resolve('burokratReviewSubmitService')),
        file: bind((call) => call.resolve('burokratReviewFileService')),
      },
    },
    workflow: {
      list: bind((call) => call.resolve('workflowListService')),
      run: bind((call) => call.resolve('workflowRunService')),
      next: bind((call) => call.resolve('workflowNextService')),
      submit: bind((call) => call.resolve('workflowSubmitService')),
    },
  };
}

/** The `puni.*` SDK, as {@link createPuniSdk} builds it. */
export type PuniSdk = ReturnType<typeof createPuniSdk>;

/** The `puni.*` SDK over a graph of its own, and a way to close that graph once done. */
export function openPuniSdk(): { readonly puni: PuniSdk; close(): Promise<void> } {
  const container = createPuniContainer();
  return { puni: createPuniSdk(container), close: () => container.close() };
}
