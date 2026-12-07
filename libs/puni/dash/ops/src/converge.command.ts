import { argument, constant, message, object, option, optional, string } from '@optique/core';
import type { PuniOpsCommandBindings } from './contract';

/**
 * `converge NODE [--test-vms] [--vars FILE] [--apply] [--yes] [--state FILE]`: preview the
 * node's playbook, or apply it through the `converge` workflow.
 */
export const opsConvergeParser = object({
  kind: constant('dash ops converge'),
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
    description: message`Start the converge workflow, which applies the changes once a person approves the preview, on a test machine only.`,
  }),
  yes: option('--yes', {
    description: message`With --apply, approve the preview without asking, on a test machine only.`,
  }),
  state: optional(
    option('--state', string({ metavar: 'FILE' }), {
      description: message`With --apply, keep the run's state in this file; by default a new one in puni's cache directory.`,
    }),
  ),
});

/**
 * The `ops converge` command. A preview prints the tasks that would change, their digest and
 * the file holding Ansible's whole output, and returns 0. An applying run prints its state file
 * and where it stands: done (0); waiting for a person to approve the digest, with the command
 * that does it (0); or failed or blocked at a task, with why (1). The service refuses (2) an
 * unknown node, a node with no type, a host with no `telemetry.json`, and anything converge
 * refuses before it runs, such as uncommitted playbooks or a vars file that sets `ansible_` keys.
 */
export const opsConvergeCommandBinding: PuniOpsCommandBindings['dash ops converge'] = {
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
      return 0;
    }
    const { node, state, run } = outcome;
    io.stdout(`run state: ${state}\n`);
    switch (run.status) {
      case 'done':
        io.stdout(`${node}: applied, and a second apply changed nothing\n`);
        return 0;
      case 'waiting':
        if (run.yesIgnored !== undefined)
          io.stdout(`--yes did not approve it: ${run.yesIgnored}\n`);
        io.stdout(
          `${node}: the run waits for a person to approve the preview, digest ${run.digest}\n` +
            `approve it: puni workflow submit --state ${state} --task approve --pause ${run.pause} --result FILE, FILE holding {"digest": "${run.digest}"}\n`,
        );
        return 0;
      case 'failed':
      case 'blocked':
        io.stderr(
          `error: the run ${run.status === 'failed' ? 'failed' : 'is blocked'} at ${run.task}: ${run.reason}\n`,
        );
        return 1;
    }
  },
};
