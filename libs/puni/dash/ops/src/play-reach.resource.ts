import { join } from 'node:path';
import type {
  PuniAmbientEnvironment,
  PuniFileSystem,
  PuniProcessRunner,
} from '@puni-monorepo/shared-ports';
import {
  type PuniAppliedMachine,
  type PuniConvergeNode,
  type PuniConvergeTarget,
  ownerOnlyNodeType,
} from '@puni-monorepo/shared-converge';
import {
  agentSocketInContainer,
  pinnedKnownHostsText,
  playSshArguments,
  playSshConfigText,
} from './controller-run';
import { refusedRoleConstant, roleConstantNames } from './play-guards';
import { inventoryText } from './play-report';

/** What a play's container needs from this machine to reach its node. */
export interface PuniPlayReachTools {
  readonly processRunner: PuniProcessRunner;
  readonly fileSystem: PuniFileSystem;
  readonly ambientEnvironment: PuniAmbientEnvironment;
  readonly home: () => string;
  readonly testVmsDirectory: () => string;
  readonly refuse: (reason: string) => never;
}

/** How a play reaches its node: what it mounts, its connection vars, and confirm's keys. */
export interface PuniPlayReach {
  readonly socket: string;
  readonly mounts: readonly (readonly [string, string])[];
  readonly connection: Readonly<Record<string, string>>;
  readonly confirmKeys: { readonly keys: readonly string[]; readonly jumpKnownHosts: string };
}

/**
 * Writes SSH config, pinned hosts, inventory to `files`; reach: its node via {@link
 * playSshConfigText}, others via user SSH dir; agentproxy: owner's socket, only in a person's run.
 */
export function setUpReach(
  tools: PuniPlayReachTools,
  play: {
    readonly read: PuniConvergeNode;
    readonly machine: PuniAppliedMachine;
    readonly files: string;
    readonly actor: string;
    readonly applying: boolean;
  },
): PuniPlayReach {
  const { fileSystem, processRunner, refuse } = tools;
  const { read, machine, files } = play;
  const ownerOnly = !read.isTestMachine && read.type === ownerOnlyNodeType;
  const socket =
    ownerOnly && play.actor === 'person'
      ? (tools.ambientEnvironment.variables()['SSH_AUTH_SOCK'] ?? '')
      : '';
  if (ownerOnly && play.applying && socket === '') {
    refuse(
      `${read.name} is applied with the owner's own SSH key, through the SSH agent socket, and SSH_AUTH_SOCK is not set; start ssh-agent and add the key`,
    );
  }
  if (socket !== '') {
    const tested = processRunner.run(['test', '-S', socket], { cwd: '/' });
    if (tested.kind !== 'exited' || tested.exitCode !== 0) {
      refuse(`SSH_AUTH_SOCK names ${socket}, which is not a socket; start ssh-agent again`);
    }
  }
  const ssh = join(tools.home(), '.ssh');
  const vms = tools.testVmsDirectory();
  const mounts: (readonly [string, string])[] = read.isTestMachine
    ? [[vms, vms]]
    : ownerOnly
      ? [
          // The public keys too: an alias with IdentitiesOnly, the jump host's included, offers
          // an agent key only when its IdentityFile or that file's .pub is there.
          ...[
            ...['config', 'known_hosts'].filter((name) => fileSystem.exists(join(ssh, name))),
            ...(fileSystem.exists(ssh) ? fileSystem.list(ssh) : [])
              .filter((entry) => entry.kind === 'file' && entry.name.endsWith('.pub'))
              .map((entry) => entry.name),
          ].map((name) => [join(ssh, name), `/home/controller/.ssh/${name}`] as const),
          ...(socket === '' ? [] : [[socket, agentSocketInContainer] as const]),
        ]
      : [[ssh, '/home/controller/.ssh']];
  fileSystem.write(
    join(files, 'ssh_config'),
    playSshConfigText({
      alias: read.ssh,
      machine,
      reach: read.isTestMachine ? { testVms: vms } : { agent: socket !== '' },
    }),
  );
  fileSystem.write(join(files, 'known_hosts'), pinnedKnownHostsText(machine));
  fileSystem.write(
    join(files, 'inventory.yml'),
    inventoryText({ name: read.name, type: read.type, host: read.ssh, test: read.isTestMachine }),
  );
  return {
    socket,
    mounts,
    connection: {
      ansible_host: read.ssh,
      ansible_user: machine.user,
      ansible_ssh_args: playSshArguments(!ownerOnly),
    },
    // The confirmation's keys and the forward targets' host keys: the test VMs' own, or the
    // user's (an agentproxy node's keys are the agent's). A VM `vm up` started has its own
    // forward-target pins; one started before it wrote them keeps the shared file.
    confirmKeys: read.isTestMachine
      ? { keys: [vms], jumpKnownHosts: testVmJumpKnownHosts(fileSystem, vms, read.name) }
      : ownerOnly
        ? { keys: [], jumpKnownHosts: '/home/controller/.ssh/known_hosts' }
        : { keys: ['/home/controller/.ssh'], jumpKnownHosts: '/home/controller/.ssh/known_hosts' },
  };
}

function testVmJumpKnownHosts(
  fileSystem: { readonly exists: (path: string) => boolean },
  vms: string,
  name: string,
): string {
  const own = join(vms, 'vms', name, 'jump_known_hosts');
  return fileSystem.exists(own) ? own : join(vms, 'jump_known_hosts');
}

/** Refuses a vars file that sets a role's constant, which an extra var would outrank. */
export function refuseRoleConstants(
  tools: Pick<PuniPlayReachTools, 'fileSystem' | 'refuse'>,
  target: PuniConvergeTarget,
  vars: Readonly<Record<string, unknown>> | undefined,
  ansible: string,
): void {
  const { fileSystem } = tools;
  const roles = join(ansible, 'roles');
  // A tree with no roles has no constants to protect.
  if (vars === undefined || !fileSystem.exists(roles)) return;
  const constants = roleConstantNames(
    fileSystem
      .list(roles)
      .filter((entry) => entry.kind === 'directory')
      .map((entry) => `roles/${entry.name}/vars/main.yml`)
      .filter((path) => fileSystem.exists(join(ansible, path)))
      .map((path) => ({ path, text: fileSystem.readText(join(ansible, path)) })),
  );
  const refused = refusedRoleConstant(target.vars ?? '', vars, constants);
  if (refused !== undefined) tools.refuse(refused);
}
