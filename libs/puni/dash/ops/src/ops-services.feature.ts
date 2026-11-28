import { defectCall, refuseCall, type Services, serviceOf } from '@puni-monorepo/shared-service';
import type { NodeShell, NodeShellOutcome, OpsLeaves, RemoteShellExited } from './contract';

/**
 * The remote exit of `outcome`. A refused command line is thrown as `CallRefused`; a defective
 * records repository, or an `ssh` that could not start, as `CallDefective`.
 */
function answerShell(outcome: NodeShellOutcome): RemoteShellExited {
  switch (outcome.kind) {
    case 'exited':
      return outcome;
    case 'unstarted':
      return defectCall(`ssh could not start: ${outcome.reason}`);
    case 'refused':
      return refuseCall(outcome.reason);
    case 'defective':
      return defectCall(outcome.reason);
  }
}

/**
 * The services of the ops group, each attached to this terminal from the call's workspace root:
 * `dash ops ssh` opens the node's shell or runs a command there, `dash ops k3s` runs `kubectl`
 * on the k3s node; each answers the remote exit code.
 */
export function createOpsServices({
  nodeShell,
}: {
  readonly nodeShell: NodeShell;
}): Services<OpsLeaves> {
  return {
    'dash ops ssh': serviceOf('dash ops ssh', (root, input) =>
      answerShell(nodeShell.open(root, input.node, input.command)),
    ),
    'dash ops k3s': serviceOf('dash ops k3s', (root, input) =>
      answerShell(nodeShell.runKubectl(root, input.args)),
    ),
  };
}
