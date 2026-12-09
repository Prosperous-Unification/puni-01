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
import { opsK3sCommandBinding, opsK3sParser } from './k3s.command';
import { opsVerifyCommandBinding, opsVerifyParser } from './verify.command';
import { opsTestCommandBinding, opsTestParser } from './test.command';
import { opsSshCommandBinding, opsSshParser } from './ssh.command';
import {
  opsVmDownCommandBinding,
  opsVmDownParser,
  opsVmUpCommandBinding,
  opsVmUpParser,
} from './vm.command';

const helpRequest: PuniHelpRequest = { kind: 'help', path: ['ops'] };
const vmHelpRequest: PuniHelpRequest = { kind: 'help', path: ['ops', 'vm'] };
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
    ),
  ),
  (parsed) => parsed ?? vmHelpRequest,
);

export const opsParser = map(
  optional(
    or(
      command('ssh', opsSshParser, {
        brief: message`Open a shell on a node, or run a command there.`,
      }),
      command('k3s', opsK3sParser, {
        brief: message`Run kubectl on the node that runs the k3s server.`,
      }),
      command('converge', opsConvergeParser, {
        brief: message`Preview a node's playbook, or apply it once it is released.`,
      }),
      command('verify', opsVerifyParser, {
        brief: message`Decide, read-only, whether a node is configured just right.`,
      }),
      command('test', opsTestParser, {
        brief: message`Test node types on fresh test VMs, breaking each case, and stamp them.`,
      }),
      command('vm', vmParser, { brief: message`Start and remove throwaway test VMs.` }),
      command('certs', certsParser, {
        brief: message`Make the certificates servers send their telemetry with.`,
      }),
    ),
  ),
  (parsed) => parsed ?? helpRequest,
);

export const opsCommandBindings: PuniOpsCommandBindings = {
  'dash ops ssh': opsSshCommandBinding,
  'dash ops k3s': opsK3sCommandBinding,
  'dash ops converge': opsConvergeCommandBinding,
  'dash ops verify': opsVerifyCommandBinding,
  'dash ops test': opsTestCommandBinding,
  'dash ops vm up': opsVmUpCommandBinding,
  'dash ops vm down': opsVmDownCommandBinding,
  'dash ops certs ca': opsCertsCaCommandBinding,
  'dash ops certs issue': opsCertsIssueCommandBinding,
};
