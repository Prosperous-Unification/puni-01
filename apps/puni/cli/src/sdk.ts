import { callService, type ServiceCall, type ServiceResult } from '@puni-monorepo/shared-service';
import type { LeafPath, PuniHost, PuniLeaves } from './main';

/** One SDK call: the service's bag in, its output and the call's meta out. */
export type SdkCall<Input, Output> = (call: ServiceCall<Input>) => Promise<ServiceResult<Output>>;

/**
 * The `puni.*` SDK over `host`: one function per leaf command at the command's path, so
 * `puni burokrat repo init` is `burokrat.repo.init`. Each call opens a call container holding its
 * env, runs the leaf's service, closes the container, and answers `{ output, meta }`; output is
 * data, never printed text, and a service's failure is thrown as its named exception.
 */
export function createPuniSdk(host: PuniHost) {
  const bind =
    <Path extends LeafPath>(
      path: Path,
    ): SdkCall<PuniLeaves[Path]['input'], PuniLeaves[Path]['output']> =>
    (call) =>
      callService(host, (container) => container.resolve('puniServices')[path], call);
  return {
    navigator: {
      inspection: {
        advance: bind('navigator inspection advance'),
        answer: bind('navigator inspection answer'),
      },
      intent: { advance: bind('navigator intent advance') },
      plan: { add: bind('navigator plan add') },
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
      record: { list: bind('burokrat record list') },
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
