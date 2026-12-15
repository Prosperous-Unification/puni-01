import { command, map, message, optional, or } from '@optique/core';
import type { PuniHelpRequest } from '@puni-monorepo/shared-command';
import type { PuniOpsCommandBindings } from './contract';
import {
  opsCertsCaCommandBinding,
  opsCertsCaParser,
  opsCertsIssueCommandBinding,
  opsCertsIssueParser,
} from './certs.command';
import { opsConvergeCommandBinding, opsConvergeParser } from './converge.command';
import { opsDashboardCommandBinding, opsDashboardParser } from './dashboard/dashboard.command';
import { opsK3sCommandBinding, opsK3sParser } from './k3s.command';
import { opsVerifyCommandBinding, opsVerifyParser } from './verify.command';
import { opsTestCommandBinding, opsTestParser } from './test.command';
import { opsSshCommandBinding, opsSshParser } from './ssh.command';
import { opsNodeListCommandBinding, opsNodeListParser } from './node-list.command';
import {
  opsVmDownCommandBinding,
  opsVmDownParser,
  opsVmUpCommandBinding,
  opsVmUpParser,
} from './vm.command';

const helpRequest: PuniHelpRequest = { kind: 'help', path: ['ops'] };
const vmHelpRequest: PuniHelpRequest = { kind: 'help', path: ['ops', 'vm'] };
const nodeHelpRequest: PuniHelpRequest = { kind: 'help', path: ['ops', 'node'] };
const certsHelpRequest: PuniHelpRequest = { kind: 'help', path: ['ops', 'certs'] };

const certsParser = map(
  optional(
    or(
      command('ca', opsCertsCaParser, {
        brief: message`Make a certificate authority the proxy server's collectors trust.`,
      }),
      command('issue', opsCertsIssueParser, {
        brief: message`Issue a node's or a collector's certificate, signed by an authority.`,
      }),
    ),
  ),
  (parsed) => parsed ?? certsHelpRequest,
);

const vmParser = map(
  optional(
    or(
      command('up', opsVmUpParser, {
        brief: message`Start a throwaway test VM and add it to the test VMs' inventory.`,
      }),
      command('down', opsVmDownParser, { brief: message`Remove a test VM, or every one.` }),
      command('test', opsTestParser, {
        brief: message`Test node types on fresh test VMs, breaking each case, and stamp them.`,
      }),
    ),
  ),
  (parsed) => parsed ?? vmHelpRequest,
);

const nodeParser = map(
  optional(
    or(
      command('list', opsNodeListParser, {
        brief: message`List the nodes of an inventory: each one's name, type and since when puni manages it.`,
      }),
      command('ssh', opsSshParser, {
        brief: message`Open a shell on a node, or run a command there.`,
      }),
      command('converge', opsConvergeParser, {
        brief: message`Preview a node's playbook, or apply it once puni manages the node.`,
      }),
      command('verify', opsVerifyParser, {
        brief: message`Decide, read-only, whether a node is configured just right.`,
      }),
    ),
  ),
  (parsed) => parsed ?? nodeHelpRequest,
);

export const opsParser = map(
  optional(
    or(
      command('node', nodeParser, {
        brief: message`List the nodes, reach one over SSH, converge it or verify it.`,
      }),
      command('k3s', opsK3sParser, {
        brief: message`Run kubectl on the node that runs the k3s server.`,
      }),
      command('vm', vmParser, {
        brief: message`Start and remove throwaway test VMs, and test node types on them.`,
      }),
      command('certs', certsParser, {
        brief: message`Make the certificates servers send their telemetry with.`,
      }),
      command('dashboard', opsDashboardParser, {
        brief: message`Open Argo CD's or Argo Workflows' dashboard on this machine, read-only, until Ctrl-C.`,
      }),
    ),
  ),
  (parsed) => parsed ?? helpRequest,
);

export const opsCommandBindings: PuniOpsCommandBindings = {
  'dash ops node list': opsNodeListCommandBinding,
  'dash ops node ssh': opsSshCommandBinding,
  'dash ops k3s': opsK3sCommandBinding,
  'dash ops dashboard': opsDashboardCommandBinding,
  'dash ops node converge': opsConvergeCommandBinding,
  'dash ops node verify': opsVerifyCommandBinding,
  'dash ops vm test': opsTestCommandBinding,
  'dash ops vm up': opsVmUpCommandBinding,
  'dash ops vm down': opsVmDownCommandBinding,
  'dash ops certs ca': opsCertsCaCommandBinding,
  'dash ops certs issue': opsCertsIssueCommandBinding,
};
