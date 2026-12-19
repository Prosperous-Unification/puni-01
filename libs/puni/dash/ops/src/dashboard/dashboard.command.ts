import {
  argument,
  choice,
  constant,
  integer,
  message,
  object,
  option,
  optional,
  string,
} from '@optique/core';
import { puniExitCodes } from '@puni-monorepo/shared-command';
import type { PuniOpsCommandBindings } from '../contract';
import { dashboardNames } from './dashboards';

export const opsDashboardParser = object({
  kind: constant('dash ops dashboard'),
  dashboard: argument(choice(dashboardNames, { metavar: 'DASHBOARD' }), {
    description: message`argocd: Argo CD's, logged in to as its viewer with a password; workflows: Argo Workflows', logged in to with a token that can only read and ends in eight hours. Both can change nothing.`,
  }),
  port: optional(
    option('--port', integer({ metavar: 'PORT', min: 1024, max: 65535 }), {
      description: message`The port on this machine's 127.0.0.1 to open it at, the dashboard's own unless given. A port in use is refused by its number.`,
    }),
  ),
  testVm: optional(
    option('--test-vm', string({ metavar: 'NAME' }), {
      description: message`Open the dashboard of a test VM of the test VMs' inventory, not of the records' k3s server.`,
    }),
  ),
});

export const opsDashboardCommandBinding: PuniOpsCommandBindings['dash ops dashboard'] = {
  input: ({ dashboard, port, testVm }) => ({ dashboard, port, testVm }),
  print({ address, node, exitCode }, io) {
    if (exitCode === 0) {
      io.stderr(`the forward from ${address} to ${node} is closed\n`);
      return puniExitCodes.done.code;
    }
    io.stderr(
      `error: the forward from ${address} to ${node} ended: ssh exited ${String(exitCode)}\n`,
    );
    return exitCode;
  },
};
