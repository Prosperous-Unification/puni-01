import {
  callService,
  type PuniService,
  type PuniServiceCall,
  type PuniServiceHost,
  type PuniServiceResult,
} from '@puni-monorepo/shared-service';
import type { PuniCandidateOperations } from '@puni-monorepo/burokrat-record';
import type { PuniPlanOperations } from '@puni-monorepo/navigator-plan';
import type { PuniPlanningRunOperations } from '@puni-monorepo/navigator-planning';
import type { PuniLeaves } from './main';

/** What each service of `puni` takes and answers, by path: the leaves, and those only workflows call. */
type PuniOperations = PuniLeaves &
  PuniCandidateOperations &
  PuniPlanOperations &
  PuniPlanningRunOperations;

/** Every service of `puni`, by path. */
export type PuniServices = {
  readonly [Path in keyof PuniOperations]: PuniService<
    PuniOperations[Path]['input'],
    PuniOperations[Path]['output']
  >;
};

/** One SDK call: the service's bag in, its output and the call's meta out. */
export type PuniSdkCall<Input, Output> = (
  call: PuniServiceCall<Input>,
) => Promise<PuniServiceResult<Output>>;

/**
 * The `puni.*` SDK over `host`: one function per leaf command at the command's path, so
 * `puni burokrat repo init` is `burokrat.repo.init`,
 * and one for each service only workflows call. Each call opens a call container holding its env,
 * runs the service, closes the container, and answers `{ output, meta }`; output is
 * data, never printed text, and a service's failure is thrown as its named exception.
 */
export function createPuniSdk(host: PuniServiceHost<{ readonly puniServices: PuniServices }>) {
  const bind =
    <Path extends keyof PuniOperations>(
      path: Path,
    ): PuniSdkCall<PuniOperations[Path]['input'], PuniOperations[Path]['output']> =>
    (call) =>
      callService(host, (container) => container.resolve('puniServices')[path], call);
  return {
    navigator: {
      planning: {
        pin: {
          plan: bind('navigator planning pin plan'),
        },
        look: bind('navigator planning look'),
      },
      plan: {
        add: bind('navigator plan add'),
        export: bind('navigator plan export'),
        impact: bind('navigator plan impact'),
        judge: bind('navigator plan judge'),
      },
      research: { add: bind('navigator research add') },
    },
    dash: {
      ops: {
        ssh: bind('dash ops ssh'),
        k3s: bind('dash ops k3s'),
        converge: bind('dash ops converge'),
        vm: { up: bind('dash ops vm up'), down: bind('dash ops vm down') },
        certs: { ca: bind('dash ops certs ca'), issue: bind('dash ops certs issue') },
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
      cancel: bind('workflow cancel'),
      describe: bind('workflow describe'),
      match: bind('workflow match'),
    },
  };
}

/** The `puni.*` SDK, as {@link createPuniSdk} builds it. */
export type PuniSdk = ReturnType<typeof createPuniSdk>;
