import { puniExitCodes } from '@puni-monorepo/shared-command';
import { argument, constant, message, object, option, optional, string } from '@optique/core';
import type { PuniOpsCommandBindings } from './contract';

export const opsConvergeParser = object({
  kind: constant('dash ops node converge'),
  node: argument(string({ metavar: 'NODE' }), {
    description: message`The node, by its name in its inventory.`,
  }),
  testVms: option('--test-vms', {
    description: message`Name the node from the test VMs' inventory, which puni dash ops vm up writes, rather than the records repository's.`,
  }),
  vars: optional(
    option('--vars', string({ metavar: 'FILE' }), {
      description: message`A JSON file of extra Ansible variables for the playbook.`,
    }),
  ),
  apply: option('--apply', {
    description: message`Start the converge workflow, which applies the changes once a person approves the preview: to a test machine, or to a real node puni manages, from the time the owner set in its puniManagedFrom. Only the owner applies an agentproxy node.`,
  }),
  yes: option('--yes', {
    description: message`With --apply, approve the preview without asking, on a test machine only; refused for an agentproxy node.`,
  }),
  state: optional(
    option('--state', string({ metavar: 'FILE' }), {
      description: message`With --apply, keep the run's state in this file. The default is a new private directory under dash/runs in the records repository.`,
    }),
  ),
});

export const opsConvergeCommandBinding: PuniOpsCommandBindings['dash ops node converge'] = {
  input: ({ node, testVms, vars, apply, yes, state }) => ({
    node,
    testVms,
    apply,
    yes,
    ...(vars === undefined ? {} : { vars }),
    ...(state === undefined ? {} : { state }),
  }),
  print(outcome, io) {
    if (outcome.kind === 'previewed') {
      const { node, changed, digest } = outcome;
      io.stdout(
        changed.length === 0
          ? `${node} would change nothing\n`
          : `${node} would change ${String(changed.length)} tasks:\n${changed.map((task) => `  ${task}\n`).join('')}`,
      );
      io.stdout(`digest: ${digest}\nAnsible's whole output: ${outcome.log}\n`);
      return puniExitCodes.done.code;
    }
    const { node, state, run } = outcome;
    io.stdout(`run state: ${state}\n`);
    switch (run.status) {
      case 'done':
        io.stdout(`${node}: applied, and a second apply changed nothing\n`);
        io.stdout(`published receipt: ${run.receipt}\n`);
        return puniExitCodes.done.code;
      case 'waiting':
        if (run.yesIgnored !== undefined)
          io.stdout(`--yes did not approve it: ${run.yesIgnored}\n`);
        io.stdout(
          `${node}: the run waits for a person to approve the preview, digest ${run.digest}\n` +
            `approve it: puni workflow submit --state ${state} --task approve --pause ${run.pause} --result FILE, FILE holding {"digest": "${run.digest}"}\n`,
        );
        return puniExitCodes.done.code;
      case 'failed':
      case 'blocked':
        io.stderr(
          `error: the run ${run.status === 'failed' ? 'failed' : 'is blocked'} at ${run.task}: ${run.reason}\n`,
        );
        return puniExitCodes.failed.code;
    }
  },
};
