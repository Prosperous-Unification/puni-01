import { command, map, message, optional, or } from '@optique/core';
import type { HelpRequest } from '@puni-monorepo/shared-command';
import type { OpsCommands } from './contract';
import { convergeCommand, convergeParser } from './converge.command';
import { k3sCommand, k3sParser } from './k3s.command';
import { sshCommand, sshParser } from './ssh.command';
import { vmDownCommand, vmDownParser, vmUpCommand, vmUpParser } from './vm.command';

const helpRequest: HelpRequest = { kind: 'help', path: ['ops'] };
const vmHelpRequest: HelpRequest = { kind: 'help', path: ['ops', 'vm'] };

/** The `ops vm` sub-group, parsed after its name. A bare `ops vm` yields its help. */
const vmParser = map(
  optional(
    or(
      command('up', vmUpParser, {
        brief: message`Start a throwaway test VM and add it to the test VMs' inventory.`,
      }),
      command('down', vmDownParser, { brief: message`Remove a test VM, or every one.` }),
    ),
  ),
  (leaf) => leaf ?? vmHelpRequest,
);

/**
 * The `ops` sub-group, parsed after its name. A bare `ops` yields a request to print the
 * sub-group's help.
 */
export const opsParser = map(
  optional(
    or(
      command('ssh', sshParser, {
        brief: message`Open a shell on a node, or run a command there.`,
      }),
      command('k3s', k3sParser, {
        brief: message`Run kubectl on the node that runs the k3s server.`,
      }),
      command('converge', convergeParser, {
        brief: message`Preview a node's playbook, or apply it to a test machine.`,
      }),
      command('vm', vmParser, { brief: message`Start and remove throwaway test VMs.` }),
    ),
  ),
  (leaf) => leaf ?? helpRequest,
);

/** The commands of the ops group, by command path. */
export const opsCommands: OpsCommands = {
  'dash ops ssh': sshCommand,
  'dash ops k3s': k3sCommand,
  'dash ops converge': convergeCommand,
  'dash ops vm up': vmUpCommand,
  'dash ops vm down': vmDownCommand,
};
