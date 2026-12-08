import type { PuniTraceSender } from '@puni-monorepo/shared-workflow';
import type { PuniConvergeHost } from '@puni-monorepo/shared-converge';
import type { PuniConvergeControllerResource } from './contract';

/** The controller guards every apply itself, whatever checks a caller skips. */
export function createConvergeHost({
  convergeController,
  clock,
  traceSender,
}: {
  readonly convergeController: PuniConvergeControllerResource;
  readonly clock: { now(): Date };
  readonly traceSender: PuniTraceSender;
}): PuniConvergeHost {
  return {
    collector: () => convergeController.collector(),
    node: (target) => Promise.resolve().then(() => convergeController.node(target)),
    pin: (target) => Promise.resolve().then(() => convergeController.pin(target.cwd)),
    prepare: (target, commit, _env, signal) => convergeController.check(target, commit, signal),
    play: (target, run, env) => convergeController.play(target, run, env.actor.kind),
    send: (endpoint, body) => traceSender.send(endpoint, body),
    now: () => clock.now(),
  };
}
