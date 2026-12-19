import {
  callService,
  type PuniServiceTable,
  type PuniServiceCall,
  type PuniServiceHost,
  type PuniServiceCallResult,
} from '@puni-monorepo/shared-service';
import type { PuniRecordWorkflowOperations } from '@puni-monorepo/burokrat-record';
import type { PuniPlanWorkflowOperations } from '@puni-monorepo/navigator-plan';
import type { PuniPlanningWorkflowOperations } from '@puni-monorepo/navigator-planning';
import type { PuniAllCommandSignatures } from './main';

type PuniAllOperations = PuniAllCommandSignatures &
  PuniRecordWorkflowOperations &
  PuniPlanWorkflowOperations &
  PuniPlanningWorkflowOperations;

export type PuniServices = PuniServiceTable<PuniAllOperations>;

export type PuniSdkCall<Input, Output> = (
  call: PuniServiceCall<Input>,
) => Promise<PuniServiceCallResult<Output>>;

/** A service's failure is thrown as its named exception. */
export function createPuniSdk(host: PuniServiceHost<{ readonly puniServices: PuniServices }>) {
  const bind =
    <Path extends keyof PuniAllOperations>(
      path: Path,
    ): PuniSdkCall<PuniAllOperations[Path]['input'], PuniAllOperations[Path]['output']> =>
    (call) =>
      callService(host, (container) => container.resolve('puniServices')[path], call);
  return {
    navigator: {
      settings: {
        migrate: bind('navigator settings migrate'),
        explain: bind('navigator settings explain'),
      },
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
      idea: { add: bind('navigator idea add'), due: bind('navigator idea due') },
    },
    dash: {
      ops: {
        node: {
          list: bind('dash ops node list'),
          ssh: bind('dash ops node ssh'),
          converge: bind('dash ops node converge'),
          verify: bind('dash ops node verify'),
        },
        k3s: bind('dash ops k3s'),
        k9s: bind('dash ops k9s'),
        dashboard: bind('dash ops dashboard'),
        vm: {
          up: bind('dash ops vm up'),
          down: bind('dash ops vm down'),
          test: bind('dash ops vm test'),
        },
        certs: { ca: bind('dash ops certs ca'), issue: bind('dash ops certs issue') },
        services: {
          up: bind('dash ops services up'),
          down: bind('dash ops services down'),
          status: bind('dash ops services status'),
          env: bind('dash ops services env'),
          run: bind('dash ops services run'),
        },
      },
      run: { log: bind('dash run log') },
      resources: {
        create: bind('dash resources create'),
        list: bind('dash resources list'),
        exec: bind('dash resources exec'),
        remove: bind('dash resources remove'),
      },
      ci: { version: bind('dash ci version') },
      auth: { login: bind('dash auth login'), call: bind('dash auth call') },
      ui: {
        add: bind('dash ui add'),
        'test-browser': bind('dash ui test-browser'),
        'design-system': bind('dash ui design-system'),
        'design-check': bind('dash ui design-check'),
      },
    },
    burokrat: {
      check: bind('burokrat check'),
      principles: bind('burokrat principles'),
      priorities: bind('burokrat priorities'),
      wiki: { map: bind('burokrat wiki map'), glossary: bind('burokrat wiki glossary') },
      repo: {
        init: bind('burokrat repo init'),
        upgrade: bind('burokrat repo upgrade'),
      },
      adr: { add: bind('burokrat adr add') },
      record: {
        list: bind('burokrat record list'),
        status: bind('burokrat record status'),
        versions: bind('burokrat record versions'),
        current: bind('burokrat record current'),
        file: bind('burokrat record file'),
        check: bind('burokrat record check'),
        publish: bind('burokrat record publish'),
      },
      assess: {
        templates: bind('burokrat assess templates'),
        outcomes: bind('burokrat assess outcomes'),
      },
      skills: { install: bind('burokrat skills install'), route: bind('burokrat skills route') },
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

export type PuniSdk = ReturnType<typeof createPuniSdk>;
