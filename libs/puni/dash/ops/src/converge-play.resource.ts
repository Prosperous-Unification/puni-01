import { join } from 'node:path';
import type {
  PuniAmbientEnvironment,
  PuniFileSystem,
  PuniProcessOutcome,
  PuniProcessRunner,
} from '@puni-monorepo/shared-ports';
import {
  type PuniAppliedMachine,
  type PuniConvergeApproval,
  type PuniConvergeNode,
  type PuniConvergePlayOptions,
  type PuniConvergeTarget,
  convergePlayModes,
  ownerOnlyNodeType,
  refusalToApply,
} from '@puni-monorepo/shared-converge';
import type { PuniServiceCallEnv } from '@puni-monorepo/shared-service';
import { ensureImage } from './container-images.resource';
import type { PuniConvergeControllerResource } from './contract';
import {
  agentSocketInContainer,
  changeIdOf,
  controllerArguments,
  keptOrWhy,
  pinnedKnownHostsText,
  playSshArguments,
  playSshConfigText,
} from './controller-run';
import type { PuniPinnedMachine } from './machine-pins.resource';
import { refusedRoleConstant, roleConstantNames } from './play-guards';
import { inventoryText, readPlayReport } from './play-report';

export interface PuniConvergePlayTools {
  readonly processRunner: PuniProcessRunner;
  readonly fileSystem: PuniFileSystem;
  readonly ambientEnvironment: PuniAmbientEnvironment;
  readonly home: () => string;
  readonly testVmsDirectory: () => string;
  readonly refuse: (reason: string) => never;
  readonly node: (target: PuniConvergeTarget) => PuniConvergeNode;
  readonly machineOf: (
    node: PuniConvergeNode,
    inventory: PuniConvergeTarget['inventory'],
  ) => PuniPinnedMachine;
  readonly releaseCommitted: (target: PuniConvergeTarget) => void;
  readonly varsOf: (target: PuniConvergeTarget) => {
    readonly sha256: string;
    readonly vars: Readonly<Record<string, unknown>> | undefined;
  };
  readonly withTree: <Value>(
    cwd: string,
    commit: string,
    work: (directory: string, ansible: string) => Promise<Value>,
  ) => Promise<Value>;
  readonly runContainer: (
    node: string,
    argv: readonly string[],
    cwd: string,
    signal: AbortSignal | undefined,
    // Runs once nothing else stands between it and docker run.
    lastCheck: () => void,
  ) => Promise<PuniProcessOutcome>;
  readonly writeLog: (node: string, what: string, done: PuniProcessOutcome) => string;
  readonly stamp: () => string;
}

/**
 * A play of one node. Apply and verify run only as those tasks of the converge run whose
 * approval they carry, with the approved vars, against the approved machine and host keys; the
 * release, and whether the node is the kind of machine the preview reached, are decided again just
 * before each container starts, and an apply first previews and stops unless the digest is the
 * approved one.
 */
export function createConvergePlay(
  tools: PuniConvergePlayTools,
): PuniConvergeControllerResource['play'] {
  const { processRunner, fileSystem, refuse } = tools;

  const approvalOf = (
    request: PuniConvergePlayOptions,
    env: PuniServiceCallEnv,
  ): PuniConvergeApproval => {
    const { approval, mode } = request;
    if (approval === undefined) {
      return refuse(`the ${mode} play needs the approval of its preview, and none was given`);
    }
    const { run } = env;
    if (run?.workflow !== 'converge' || run.task !== mode || run.runId !== approval.runId) {
      refuse(
        `the ${mode} play runs only as the ${mode} task of the converge run ${approval.runId}, which approved it`,
      );
    }
    if (approval.commit !== request.commit) {
      refuse(`the approval is for the commit ${approval.commit.slice(0, 12)}, not this one`);
    }
    return approval;
  };

  const isSocket = (path: string) => {
    const tested = processRunner.run(['test', '-S', path], { cwd: '/' });
    return tested.kind === 'exited' && tested.exitCode === 0;
  };

  return async (target, request, env) => {
    const named: string = request.mode;
    if (!(convergePlayModes as readonly string[]).includes(named)) {
      refuse(`the play mode ${named} is none of ${convergePlayModes.join(', ')}`);
    }
    const { mode } = request;
    const approval = mode === 'preview' ? undefined : approvalOf(request, env);
    const decide = () => {
      const read = tools.node(target);
      if (approval === undefined) return read;
      const refusal = refusalToApply(read, { actor: env.actor.kind, given: approval.given });
      if (refusal !== undefined) refuse(refusal);
      if (read.name !== approval.node)
        refuse(`the approval is for ${approval.node}, not ${read.name}`);
      if (approval.given && !read.isTestMachine) {
        refuse(
          `${read.name} is a real node, so a person approves its preview by its digest; an approval given in advance (--yes) is refused`,
        );
      }
      if (read.isTestMachine !== approval.isTestMachine) {
        refuse(
          `${read.name} was ${approval.isTestMachine ? 'a test machine' : 'a real node'} when previewed and is not now; start a new run`,
        );
      }
      if (target.inventory === 'records') tools.releaseCommitted(target);
      return read;
    };
    decide();
    const vars = tools.varsOf(target);
    if (approval !== undefined && vars.sha256 !== approval.varsSha256) {
      refuse(
        `the vars file ${target.vars ?? '(none)'} is not what the approved preview used; start a new run`,
      );
    }
    return tools.withTree(target.cwd, request.commit, async (directory, ansible) => {
      const roles = join(ansible, 'roles');
      // A tree with no roles has no constants to protect.
      if (vars.vars !== undefined && fileSystem.exists(roles)) {
        const constants = roleConstantNames(
          fileSystem
            .list(roles)
            .filter((entry) => entry.kind === 'directory')
            .map((entry) => `roles/${entry.name}/vars/main.yml`)
            .filter((path) => fileSystem.exists(join(ansible, path)))
            .map((path) => ({ path, text: fileSystem.readText(join(ansible, path)) })),
        );
        const refused = refusedRoleConstant(target.vars ?? '', vars.vars, constants);
        if (refused !== undefined) refuse(refused);
      }
      const image = ensureImage(
        { processRunner, fileSystem },
        'puni-ansible-controller',
        join(ansible, 'controller'),
      );
      const read = decide();
      let machine: PuniAppliedMachine;
      if (approval === undefined) {
        const pinned = tools.machineOf(read, target.inventory);
        if ('refused' in pinned) return refuse(pinned.refused);
        machine = pinned.machine;
      } else {
        machine = approval.machine;
      }
      const ownerOnly = !read.isTestMachine && read.type === ownerOnlyNodeType;
      const socket =
        ownerOnly && env.actor.kind === 'person'
          ? (tools.ambientEnvironment.variables()['SSH_AUTH_SOCK'] ?? '')
          : '';
      if (ownerOnly && approval !== undefined && socket === '') {
        refuse(
          `${read.name} is applied with the owner's own SSH key, through the SSH agent socket, and SSH_AUTH_SOCK is not set; start ssh-agent and add the key`,
        );
      }
      if (socket !== '' && !isSocket(socket)) {
        refuse(`SSH_AUTH_SOCK names ${socket}, which is not a socket; start ssh-agent again`);
      }
      const ssh = join(tools.home(), '.ssh');
      const vms = tools.testVmsDirectory();
      const mounts: (readonly [string, string])[] = read.isTestMachine
        ? [[vms, vms]]
        : ownerOnly
          ? [
              ...['config', 'known_hosts']
                .filter((name) => fileSystem.exists(join(ssh, name)))
                .map((name) => [join(ssh, name), `/home/controller/.ssh/${name}`] as const),
              ...(socket === '' ? [] : [[socket, agentSocketInContainer] as const]),
            ]
          : [[ssh, '/home/controller/.ssh']];
      const files = join(directory, 'puni');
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
        inventoryText({
          name: read.name,
          type: read.type,
          host: read.ssh,
          test: read.isTestMachine,
        }),
      );
      const connection = {
        ansible_host: read.ssh,
        ansible_user: machine.user,
        ansible_ssh_args: playSshArguments(!ownerOnly),
      };
      // The confirmation's keys and the forward targets' host keys: the test VMs' own, or the
      // user's (an agentproxy node's keys are the agent's).
      const confirmKeys = read.isTestMachine
        ? { keys: [vms], jumpKnownHosts: join(vms, 'jump_known_hosts') }
        : ownerOnly
          ? { keys: [], jumpKnownHosts: '/home/controller/.ssh/known_hosts' }
          : {
              keys: ['/home/controller/.ssh'],
              jumpKnownHosts: '/home/controller/.ssh/known_hosts',
            };
      if (vars.vars !== undefined) {
        // eslint-disable-next-line puni/scrubbed-writes -- the owner's Ansible variables, which hold no failure text and are written as given
        fileSystem.write(join(files, 'vars.json'), JSON.stringify(vars.vars));
      }
      const { telemetry } = request;
      const play = async (how: 'check' | 'live', what: string) => {
        // A live play's change to SSH or the firewall is kept only once confirm, run after it
        // by this id, has made fresh logins.
        const changeId =
          how === 'live'
            ? changeIdOf(read.name, `${tools.stamp()}-${request.commit.slice(0, 8)}`)
            : '';
        fileSystem.write(
          join(files, 'connection.json'),
          // eslint-disable-next-line puni/scrubbed-writes -- how the controller reaches the node, which holds no failure text
          JSON.stringify({
            ...connection,
            ...(changeId === '' ? {} : { guard_change_id: changeId }),
          }),
        );
        const argv = controllerArguments({
          ...{ image, node: read.name, ansible, files, mounts },
          env: {
            ANSIBLE_STDOUT_CALLBACK: 'ansible.posix.json',
            PUNI_ANSIBLE_TRACING: 'true',
            OTEL_EXPORTER_OTLP_ENDPOINT: telemetry.endpoint,
            OTEL_SERVICE_NAME: 'puni-converge',
            ...(telemetry.traceparent === undefined ? {} : { TRACEPARENT: telemetry.traceparent }),
          },
          command: [
            ...['ansible-playbook', '--inventory', '/puni/inventory.yml'],
            ...(how === 'check' ? ['--check', '--diff'] : []),
            `playbooks/${read.type}.yml`,
            ...(vars.vars === undefined ? [] : ['--extra-vars', '@/puni/vars.json']),
            ...['--extra-vars', '@/puni/connection.json'],
          ],
        });
        const done = await tools.runContainer(read.name, argv, directory, request.signal, () => {
          if (approval !== undefined) decide();
        });
        const log = tools.writeLog(read.name, what, done);
        if (done.kind === 'unstarted') return refuse(`docker could not start; see ${log}`);
        const report = readPlayReport(read.name, done, {
          commit: request.commit,
          varsSha256: vars.sha256,
        });
        const unkept =
          changeId === ''
            ? undefined
            : await keptOrWhy({
                container: { image, node: read.name, ansible, files, mounts },
                play: { alias: read.ssh, changeId, agent: socket !== '', ...confirmKeys },
                playFailed: report.failed !== undefined,
                // The release and approval are decided again right before a change is kept.
                beforeConfirm: () => {
                  if (approval !== undefined) decide();
                },
                run: (confirm) =>
                  tools.runContainer(
                    read.name,
                    confirm,
                    directory,
                    request.signal,
                    () => undefined,
                  ),
                log: (done) => tools.writeLog(read.name, `${what}-confirm`, done),
              });
        const failed = [
          ...(report.failed === undefined
            ? []
            : [`${report.failed}; Ansible's whole output is in ${log}`]),
          ...(unkept === undefined ? [] : [unkept]),
        ];
        return {
          ...report,
          ...(failed.length === 0 ? {} : { failed: failed.join('; and ') }),
          log,
          varsSha256: vars.sha256,
          isTestMachine: read.isTestMachine,
          machine,
        };
      };
      if (mode !== 'apply' || approval === undefined) {
        return play(mode === 'preview' || !approval?.isTestMachine ? 'check' : 'live', mode);
      }
      const before = await play('check', 'apply-preview');
      if (before.failed !== undefined) {
        refuse(`the preview before applying failed: ${before.failed}`);
      }
      if (before.digest !== approval.digest) {
        refuse(
          `the preview changed since it was approved: approved ${approval.digest}, now ${before.digest}; start a new run to approve the new one`,
        );
      }
      return { ...(await play('live', 'apply')), applied: machine };
    });
  };
}
