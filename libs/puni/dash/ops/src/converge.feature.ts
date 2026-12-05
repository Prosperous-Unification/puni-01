import type { ConvergeControllerResource, ConvergeHost } from './contract';

/**
 * The {@link ConvergeHost}: each call goes to the {@link ConvergeControllerResource}, which reads
 * the node again every time and guards every apply itself, so a caller that skips the workflow's
 * own checks still cannot change a machine that is not a test VM.
 */
export function createConvergeHost({
  convergeController,
  clock,
}: {
  readonly convergeController: ConvergeControllerResource;
  readonly clock: { now(): Date };
}): ConvergeHost {
  return {
    collector: () => convergeController.collector(),
    node: (target) => Promise.resolve().then(() => convergeController.node(target)),
    pin: (target) => Promise.resolve().then(() => convergeController.pin(target.cwd)),
    prepare: (target, commit, _env, signal) => convergeController.check(target, commit, signal),
    play: (target, run) => convergeController.play(target, run),
    send: (endpoint, body) =>
      Promise.resolve().then(() => {
        convergeController.send(endpoint, body);
      }),
    now: () => clock.now(),
  };
}
