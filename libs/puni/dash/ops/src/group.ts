import { command, map, message, optional, or } from '@optique/core';
import type { HelpRequest } from '@puni-monorepo/shared-command';
import type { OpsCommands } from './contract';
import { k3sCommand, k3sParser } from './k3s.command';
import { sshCommand, sshParser } from './ssh.command';

const helpRequest: HelpRequest = { kind: 'help', path: ['ops'] };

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
    ),
  ),
  (leaf) => leaf ?? helpRequest,
);

/** The commands of the ops group, by command path. */
export const opsCommands: OpsCommands = {
  'dash ops ssh': sshCommand,
  'dash ops k3s': k3sCommand,
};
