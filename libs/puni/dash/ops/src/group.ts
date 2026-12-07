import { command, map, message, optional, or } from '@optique/core';
import type { PuniHelpRequest } from '@puni-monorepo/shared-command';
import type { PuniOpsCommands } from './contract';
import {
  certsCaCommand,
  certsCaParser,
  certsIssueCommand,
  certsIssueParser,
} from './certs.command';
import { convergeCommand, convergeParser } from './converge.command';
import { k3sCommand, k3sParser } from './k3s.command';
import { sshCommand, sshParser } from './ssh.command';
import { vmDownCommand, vmDownParser, vmUpCommand, vmUpParser } from './vm.command';

const helpRequest: PuniHelpRequest = { kind: 'help', path: ['ops'] };
const vmHelpRequest: PuniHelpRequest = { kind: 'help', path: ['ops', 'vm'] };
const certsHelpRequest: PuniHelpRequest = { kind: 'help', path: ['ops', 'certs'] };

/** The `ops certs` sub-group, parsed after its name. A bare `ops certs` yields its help. */
const certsParser = map(
  optional(
    or(
      command('ca', certsCaParser, {
        brief: message`Make a certificate authority the proxy server's collectors trust.`,
      }),
      command('issue', certsIssueParser, {
        brief: message`Issue a node's or a collector's certificate, signed by an authority.`,
      }),
    ),
  ),
  (parsed) => parsed ?? certsHelpRequest,
);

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
  (parsed) => parsed ?? vmHelpRequest,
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
      command('certs', certsParser, {
        brief: message`Make the certificates servers send their telemetry with.`,
      }),
    ),
  ),
  (parsed) => parsed ?? helpRequest,
);

/** The commands of the ops group, by command path. */
export const opsCommands: PuniOpsCommands = {
  'dash ops ssh': sshCommand,
  'dash ops k3s': k3sCommand,
  'dash ops converge': convergeCommand,
  'dash ops vm up': vmUpCommand,
  'dash ops vm down': vmDownCommand,
  'dash ops certs ca': certsCaCommand,
  'dash ops certs issue': certsIssueCommand,
};
