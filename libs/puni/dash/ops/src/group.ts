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
import { opsK9sCommandBinding, opsK9sParser } from './k9s/k9s.command';
import { opsVerifyCommandBinding, opsVerifyParser } from './verify.command';
import { opsTestCommandBinding, opsTestParser } from './test.command';
import { opsSshCommandBinding, opsSshParser } from './ssh.command';
import { opsNodeListCommandBinding, opsNodeListParser } from './node-list.command';
import {
  opsServicesDownCommandBinding,
  opsServicesDownParser,
  opsServicesEnvCommandBinding,
  opsServicesEnvParser,
  opsServicesRunCommandBinding,
  opsServicesRunParser,
  opsServicesStatusCommandBinding,
  opsServicesStatusParser,
  opsServicesUpCommandBinding,
  opsServicesUpParser,
} from './services.command';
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
const servicesHelpRequest: PuniHelpRequest = { kind: 'help', path: ['ops', 'services'] };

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

/**
 * The shared test services: one Postgres server (a database per consumer, by lease) and one
 * Keycloak per target, which concurrent test runs share instead of each starting its own. Each is
 * handed out on its own, only while it is up and answers: env prints Keycloak's URL, and run gives
 * its command Keycloak's URL and a Postgres database of its own, leased while it runs. Only the
 * target local is served until a remote can be probed.
 */
const servicesParser = map(
  optional(
    or(
      command('up', opsServicesUpParser, {
        brief: message`Start the shared test services from CI's pins, restart stopped ones in place, or keep the healthy ones.`,
      }),
      command('down', opsServicesDownParser, {
        brief: message`Remove shared test services; live Postgres leases, or a stopped Postgres whose leases cannot be read, refuse it unless forced.`,
      }),
      command('status', opsServicesStatusParser, {
        brief: message`Show each shared service's health, port, pin, drift, memory, uptime and leases, and this host's test memory.`,
      }),
      command('env', opsServicesEnvParser, {
        brief: message`Print a shell line exporting the Keycloak URL; Postgres is handed out only by run.`,
      }),
      command('run', opsServicesRunParser, {
        brief: message`Run a command with the shared services that are up, and a Postgres database of its own.`,
      }),
    ),
  ),
  (parsed) => parsed ?? servicesHelpRequest,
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
      command('k9s', opsK9sParser, {
        brief: message`Open k9s on this machine against a node's k3s cluster, through SSH.`,
      }),
      command('vm', vmParser, {
        brief: message`Start and remove throwaway test VMs, and test node types on them.`,
      }),
      command('services', servicesParser, {
        brief: message`Start, show, hand out and remove the Postgres and Keycloak that tests share.`,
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
  'dash ops k9s': opsK9sCommandBinding,
  'dash ops node converge': opsConvergeCommandBinding,
  'dash ops node verify': opsVerifyCommandBinding,
  'dash ops vm test': opsTestCommandBinding,
  'dash ops vm up': opsVmUpCommandBinding,
  'dash ops vm down': opsVmDownCommandBinding,
  'dash ops services up': opsServicesUpCommandBinding,
  'dash ops services down': opsServicesDownCommandBinding,
  'dash ops services status': opsServicesStatusCommandBinding,
  'dash ops services env': opsServicesEnvCommandBinding,
  'dash ops services run': opsServicesRunCommandBinding,
  'dash ops certs ca': opsCertsCaCommandBinding,
  'dash ops certs issue': opsCertsIssueCommandBinding,
};
