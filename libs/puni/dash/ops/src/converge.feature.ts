import type { TraceSender } from '@puni-monorepo/shared-workflow';
import type { ConvergeControllerResource, ConvergeHost } from './contract';

/**
 * The {@link ConvergeHost}: each call but `send` goes to the {@link ConvergeControllerResource},
 * which reads the node again every time and guards every apply itself, so a caller that skips the
 * workflow's own checks still cannot change a machine that is not a test VM. `send` goes to the
 * host's {@link TraceSender}, which every workflow run's spans go through.
 */
export function createConvergeHost({
  convergeController,
  clock,
  traceSender,
}: {
  readonly convergeController: ConvergeControllerResource;
  readonly clock: { now(): Date };
  readonly traceSender: TraceSender;
}): ConvergeHost {
  return {
    collector: () => convergeController.collector(),
    node: (target) => Promise.resolve().then(() => convergeController.node(target)),
    pin: (target) => Promise.resolve().then(() => convergeController.pin(target.cwd)),
    prepare: (target, commit, _env, signal) => convergeController.check(target, commit, signal),
    play: (target, run) => convergeController.play(target, run),
    send: (endpoint, body) => traceSender.send(endpoint, body),
    now: () => clock.now(),
  };
}
