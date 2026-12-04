import {
  callService,
  type Service,
  type ServiceCall,
  type ServiceHost,
  type ServiceResult,
} from '@puni-monorepo/shared-service';
import type { CandidateOperations } from '@puni-monorepo/burokrat-record';
import type { InspectionOperations } from '@puni-monorepo/navigator-inspection';
import type { IntentOperations } from '@puni-monorepo/navigator-intent';
import type { PlanOperations } from '@puni-monorepo/navigator-plan';
import type { PlanningRunOperations } from '@puni-monorepo/navigator-planning';
import type { PuniLeaves } from './main';

/** What each service of `puni` takes and answers, by path: the leaves, and those only workflows call. */
type PuniOperations = PuniLeaves &
  CandidateOperations &
  InspectionOperations &
  IntentOperations &
  PlanOperations &
  PlanningRunOperations;

/** Every service of `puni`, by path. */
export type PuniServices = {
  readonly [Path in keyof PuniOperations]: Service<
    PuniOperations[Path]['input'],
    PuniOperations[Path]['output']
  >;
};

/** One SDK call: the service's bag in, its output and the call's meta out. */
export type SdkCall<Input, Output> = (call: ServiceCall<Input>) => Promise<ServiceResult<Output>>;

/**
 * The `puni.*` SDK over `host`: one function per leaf command at the command's path, so
 * `puni burokrat repo init` is `burokrat.repo.init`,
 * and one for each service only workflows call. Each call opens a call container holding its env,
 * runs the service, closes the container, and answers `{ output, meta }`; output is
 * data, never printed text, and a service's failure is thrown as its named exception.
 */
export function createPuniSdk(host: ServiceHost<{ readonly puniServices: PuniServices }>) {
  const bind =
    <Path extends keyof PuniOperations>(
      path: Path,
    ): SdkCall<PuniOperations[Path]['input'], PuniOperations[Path]['output']> =>
    (call) =>
      callService(host, (container) => container.resolve('puniServices')[path], call);
  return {
    navigator: {
      inspection: {
        advance: bind('navigator inspection advance'),
        answer: bind('navigator inspection answer'),
        answers: bind('navigator inspection answers'),
        close: bind('navigator inspection close'),
        pin: bind('navigator inspection pin'),
        start: bind('navigator inspection start'),
      },
      intent: {
        advance: bind('navigator intent advance'),
        start: bind('navigator intent start'),
      },
      planning: {
        pin: {
          inspect: bind('navigator planning pin inspect'),
          intent: bind('navigator planning pin intent'),
          plan: bind('navigator planning pin plan'),
        },
        look: bind('navigator planning look'),
      },
      plan: {
        add: bind('navigator plan add'),
        advance: bind('navigator plan advance'),
        export: bind('navigator plan export'),
        judge: bind('navigator plan judge'),
        start: bind('navigator plan start'),
      },
      research: { add: bind('navigator research add') },
    },
    dash: {
      ops: {
        ssh: bind('dash ops ssh'),
        k3s: bind('dash ops k3s'),
      },
      run: { log: bind('dash run log') },
      resources: {
        create: bind('dash resources create'),
        list: bind('dash resources list'),
        exec: bind('dash resources exec'),
        remove: bind('dash resources remove'),
      },
    },
    burokrat: {
      check: bind('burokrat check'),
      wiki: { map: bind('burokrat wiki map') },
      repo: {
        init: bind('burokrat repo init'),
        upgrade: bind('burokrat repo upgrade'),
      },
      adr: { add: bind('burokrat adr add') },
      record: {
        list: bind('burokrat record list'),
        status: bind('burokrat record status'),
        current: bind('burokrat record current'),
        input: bind('burokrat record input'),
        claims: bind('burokrat record claims'),
        file: bind('burokrat record file'),
        check: bind('burokrat record check'),
        publish: bind('burokrat record publish'),
      },
      assess: {
        templates: bind('burokrat assess templates'),
        outcomes: bind('burokrat assess outcomes'),
      },
      skills: { install: bind('burokrat skills install') },
      review: {
        start: bind('burokrat review start'),
        next: bind('burokrat review next'),
        submit: bind('burokrat review submit'),
        file: bind('burokrat review file'),
      },
    },
    workflow: {
      list: bind('workflow list'),
      run: bind('workflow run'),
      next: bind('workflow next'),
      submit: bind('workflow submit'),
      sync: bind('workflow sync'),
      status: bind('workflow status'),
      describe: bind('workflow describe'),
      match: bind('workflow match'),
    },
  };
}

/** The `puni.*` SDK, as {@link createPuniSdk} builds it. */
export type PuniSdk = ReturnType<typeof createPuniSdk>;
