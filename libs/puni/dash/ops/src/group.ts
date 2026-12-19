import { command, map, message, optional, or } from '@optique/core';
import { describedCommand, type PuniHelpRequest } from '@puni-monorepo/shared-command';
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
      describedCommand('ca', opsCertsCaParser, {
        brief: message`Make a certificate authority the proxy server's collectors trust.`,
        description: message`Makes the authority's certificate and private key with openssl in the certs directory of puni's data directory, and prints both paths. platform signs servers' telemetry certificates, sessions the agent host's. An authority that exists is never replaced: the command refuses.`,
        examples: [
          {
            line: 'puni dash ops certs ca platform',
            says: 'Make the authority that signs telemetry certificates.',
          },
          {
            line: 'puni dash ops certs ca sessions',
            says: "Make the authority that signs the agent host's certificates.",
          },
        ],
      }),
      describedCommand('issue', opsCertsIssueParser, {
        brief: message`Issue a node's or a collector's certificate, signed by an authority.`,
        description: message`Makes a certificate and private key for NAME with openssl, signed by the authority --ca names, and prints both paths. A client certificate is for a node sending telemetry; a server certificate is for a collector receiving it and needs --address. It refuses when the authority does not exist yet or the certificate already does.`,
        examples: [
          {
            line: 'puni dash ops certs issue m1plat1 --ca platform --use client',
            says: 'Issue the certificate m1plat1 sends its telemetry with.',
          },
          {
            line: 'puni dash ops certs issue m1plat1 --ca platform --use server --address ADDRESS',
            says: 'Issue the certificate a collector on m1plat1 serves telemetry on ADDRESS with.',
          },
        ],
      }),
    ),
  ),
  (parsed) => parsed ?? certsHelpRequest,
);

const vmParser = map(
  optional(
    or(
      describedCommand('up', opsVmUpParser, {
        brief: message`Start a throwaway test VM and add it to the test VMs' inventory.`,
        description: message`Starts a VM from the test image infra/ansible/versions.json locks, in a Docker container, with its SSH on 127.0.0.1 at PORT, and prints the test VMs' directory under puni's cache. Its type comes from its name, such as bast in t1bast1. It refuses before anything starts when this host has too little memory free.`,
        examples: [
          {
            line: 'puni dash ops vm up t1bast1 2222',
            says: 'Start a bast test VM whose SSH is on local port 2222.',
          },
        ],
      }),
      describedCommand('down', opsVmDownParser, {
        brief: message`Remove a test VM, or every one.`,
        description: message`Removes the VM's container and directory, forgets its host key and drops it from the test VMs' inventory. With --all, removes every test VM and their SSH key. It refuses a name that puni dash ops vm up did not start.`,
        examples: [
          { line: 'puni dash ops vm down t1bast1', says: 'Remove one test VM.' },
          { line: 'puni dash ops vm down --all', says: 'Remove every test VM.' },
        ],
      }),
      describedCommand('test', opsTestParser, {
        brief: message`Test node types on fresh test VMs, breaking each case, and stamp them.`,
        description: message`For each type, starts a fresh test VM, applies the type's playbook, reapplies it, verifies it, breaks each case and checks the probes catch it and the apply repairs it, then runs the scenarios. It writes a stamp per type in puni's cache; a real node is converged only once a full test of its type passed at the infra/ansible it would apply. A passed VM is removed, a failed one kept.`,
        examples: [
          { line: 'puni dash ops vm test plat', says: 'Test the plat type in full and stamp it.' },
          {
            line: 'puni dash ops vm test bast agent',
            says: 'Test two types, each on its own VM.',
          },
          {
            line: 'puni dash ops vm test plat --quick',
            says: 'Break only the cases of changed roles; no real node rests on it.',
          },
        ],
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
      describedCommand('up', opsServicesUpParser, {
        brief: message`Start the shared test services from CI's pins, restart stopped ones in place, or keep the healthy ones.`,
        description: message`Starts Postgres, Keycloak or both as containers on this host, from the images ci.yml pins, and prints each one's container and port on 127.0.0.1. A service already up and healthy on its pin is kept. Use it before tests that need the services.`,
        examples: [
          { line: 'puni dash ops services up', says: 'Start every shared service.' },
          { line: 'puni dash ops services up postgres', says: 'Start only Postgres.' },
        ],
      }),
      describedCommand('down', opsServicesDownParser, {
        brief: message`Remove shared test services; live Postgres leases, or a stopped Postgres whose leases cannot be read, refuse it unless forced.`,
        description: message`Removes the named services' containers, or every one's. While a test run holds a Postgres lease, it refuses; --force drops the leases instead. Use it to free memory, or to move a drifted service to its pin with up after.`,
        examples: [
          { line: 'puni dash ops services down', says: 'Remove every shared service.' },
          {
            line: 'puni dash ops services down postgres --force',
            says: 'Remove Postgres even while runs hold leases.',
          },
        ],
      }),
      describedCommand('status', opsServicesStatusParser, {
        brief: message`Show each shared service's health, port, pin, drift, memory, uptime and leases, and this host's test memory.`,
        description: message`Reads the services' containers and prints, for each, its health, port, image, pin, drift, memory, uptime, masked password and Postgres leases. It also lists the test containers, test VMs and converge controllers running here, and the memory this host has free. It changes nothing.`,
        examples: [{ line: 'puni dash ops services status', says: 'Show the shared services.' }],
      }),
      describedCommand('env', opsServicesEnvParser, {
        brief: message`Print a shell line exporting the Keycloak URL; Postgres is handed out only by run.`,
        description: message`Prints export PUNI_TEST_KEYCLOAK_URL=... when Keycloak is up and answers, for a shell to evaluate. Postgres gets no line: a command gets a database of its own only through puni dash ops services run.`,
        examples: [
          {
            line: 'puni dash ops services env',
            says: 'Print the line to paste into a shell.',
          },
        ],
      }),
      describedCommand('run', opsServicesRunParser, {
        brief: message`Run a command with the shared services that are up, and a Postgres database of its own.`,
        description: message`Runs the command in this terminal with PUNI_TEST_KEYCLOAK_URL and PUNI_TEST_POSTGRES_URL set for the services that are up, the Postgres one naming a database leased to this run alone. The database is dropped when the command ends, and the command's exit is the run's.`,
        examples: [
          {
            line: 'puni dash ops services run -- bun test',
            says: 'Run the tests with the shared services.',
          },
        ],
      }),
    ),
  ),
  (parsed) => parsed ?? servicesHelpRequest,
);

const nodeParser = map(
  optional(
    or(
      describedCommand('list', opsNodeListParser, {
        brief: message`List the nodes of an inventory: each one's name, type and since when puni manages it.`,
        description: message`Reads the records repository's node inventory, or with --inventory test-vms the one puni dash ops vm up writes, and prints one line per node. A node with no puniManagedFrom is not managed: converge only previews it.`,
        examples: [
          { line: 'puni dash ops node list', says: 'List the nodes of the records.' },
          {
            line: 'puni dash ops node list --inventory test-vms',
            says: 'List the test VMs that are up.',
          },
          { line: 'puni dash ops node list --json', says: 'Print the nodes as JSON.' },
        ],
      }),
      describedCommand('ssh', opsSshParser, {
        brief: message`Open a shell on a node, or run a command there.`,
        description: message`Looks the node up in the records repository's dash/ops/nodes.json and reaches it over SSH as the inventory says. With no command it opens an interactive shell; with one, it runs it there and exits with its exit code.`,
        examples: [
          { line: 'puni dash ops node ssh m1plat1', says: 'Open a shell on m1plat1.' },
          { line: 'puni dash ops node ssh m1plat1 uptime', says: 'Run one command on m1plat1.' },
        ],
      }),
      describedCommand('converge', opsConvergeParser, {
        brief: message`Preview a node's playbook, or apply it once puni manages the node.`,
        description: message`Without --apply, runs the node's playbook in Ansible's check mode and prints the tasks it would change and the preview's digest; it changes nothing. With --apply, it changes the node, real or test: a workflow waits for a person to approve the preview, applies it, and is done only when a second apply changes nothing. A real node is applied only from its puniManagedFrom, and only once a full puni dash ops vm test of its type passed at the same infra/ansible.`,
        examples: [
          {
            line: 'puni dash ops node converge m1plat1',
            says: "Preview what m1plat1's playbook would change.",
          },
          {
            line: 'puni dash ops node converge m1plat1 --apply',
            says: 'Apply it to the real node once a person approves the preview.',
          },
          {
            line: 'puni dash ops node converge t1plat1 --test-vms --apply --yes',
            says: 'Apply to a test VM, approving without asking.',
          },
        ],
      }),
      describedCommand('verify', opsVerifyParser, {
        brief: message`Decide, read-only, whether a node is configured just right.`,
        description: message`Previews the node's playbook, runs infra/ansible/tests/verify.yml there and judges each case of its type and each inventory list, changing nothing. The node is just right when every case and list passes and the preview would change nothing but upkeep; it exits 1 otherwise. Addresses are left out of what it prints.`,
        examples: [
          { line: 'puni dash ops node verify m1plat1', says: 'Check m1plat1 against its cases.' },
          {
            line: 'puni dash ops node verify t1plat1 --inventory test-vms --json',
            says: 'Check a test VM and print the verdict as JSON.',
          },
        ],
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
      describedCommand('k3s', opsK3sParser, {
        brief: message`Run kubectl on the node that runs the k3s server.`,
        description: message`Finds the node with the k3s-server role in the records repository's inventory and runs k3s kubectl there over SSH, with the arguments given. A first argument that starts with - needs -- before it. Use puni dash ops k9s to work with the cluster from this machine instead.`,
        examples: [
          { line: 'puni dash ops k3s get nodes', says: "List the cluster's nodes." },
          { line: 'puni dash ops k3s get pods -A', says: 'List the pods of every namespace.' },
        ],
      }),
      describedCommand('k9s', opsK9sParser, {
        brief: message`Open k9s on this machine against a node's k3s cluster, through SSH.`,
        description: message`An SSH master forwards a free local port to the node's k3s API, and a kubeconfig made for that port lives in a private directory until k9s exits. A real node opens read-only unless --write; a test VM is writable unless --read-only. Quit k9s with :q; the forward and kubeconfig go with it.`,
        examples: [
          { line: 'puni dash ops k9s', says: 'Browse the cluster of the k3s node, read-only.' },
          {
            line: 'puni dash ops k9s --kubeconfig-only',
            says: 'Then paste the export line into another shell and use kubectl.',
          },
          {
            line: 'puni dash ops k9s --test-vm t1plat1',
            says: "Work on a test VM's cluster, writable.",
          },
        ],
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
      describedCommand('dashboard', opsDashboardParser, {
        brief: message`Open Argo CD's or Argo Workflows' dashboard on this machine, read-only, until Ctrl-C.`,
        description: message`An SSH forward from 127.0.0.1 on this machine reaches the dashboard's service on the node with the k3s-server role, and prints the address and how to log in. Neither dashboard can change anything. Ctrl-C closes the forward.`,
        examples: [
          { line: 'puni dash ops dashboard argocd', says: "Open Argo CD's dashboard." },
          {
            line: 'puni dash ops dashboard workflows --port 18092',
            says: "Open Argo Workflows' dashboard at port 18092.",
          },
          {
            line: 'puni dash ops dashboard argocd --test-vm t1plat1',
            says: "Open a test VM's Argo CD dashboard.",
          },
        ],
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
