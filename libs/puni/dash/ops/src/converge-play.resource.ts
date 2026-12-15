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
  type PuniConvergePlayReport,
  type PuniConvergeTarget,
  convergePlayModes,
  refusalToApply,
} from '@puni-monorepo/shared-converge';
import type { PuniServiceCallEnv } from '@puni-monorepo/shared-service';
import { ensureImage } from './container-images.resource';
import type { PuniConvergeControllerResource, PuniTestApplyRun } from './contract';
import { changeIdOf, controllerArguments, keptOrWhy } from './controller-run';
import type { PuniPinnedMachine } from './machine-pins.resource';
import { type PuniClusterPlacement, placementVar } from './placement';
import { onlyRolesVar } from './play-guards';
import { type PuniPlayReach, refuseRoleConstants, setUpReach } from './play-reach.resource';
import { readPlayReport } from './play-report';
import { playbookRoles } from './verify-inputs';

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
  /**
   * Why a live apply of `read` at `commit` is refused for want of a passing
   * `puni dash ops vm test` of its type at that tree of infra/ansible; undefined when one stands.
   */
  readonly stampGate: (cwd: string, commit: string, read: PuniConvergeNode) => string | undefined;
  /**
   * The placement labels of every server in the cluster, from the inventory `target` names and
   * `infra/cluster/placement.json` at `commit`, refusing an inventory clusterPlacementOf refuses;
   * undefined for a commit that has no placement file, whose roles read none.
   */
  readonly placementOf: (
    target: PuniConvergeTarget,
    commit: string,
  ) => PuniClusterPlacement | undefined;
}

/** The extra vars every play is handed at the highest precedence, beside its vars file. */
function puniExtraVars(
  onlyRoles: readonly string[],
  placement: PuniClusterPlacement | undefined,
): Readonly<Record<string, unknown>> {
  return {
    [onlyRolesVar]: onlyRoles,
    ...(placement === undefined ? {} : { [placementVar]: placement }),
  };
}

/**
 * A play of one node. Apply and verify run only as those tasks of the converge run whose
 * approval they carry, with the approved vars, against the approved machine and host keys; the
 * node's puniManagedFrom, the stamp of a passing `puni dash ops vm test` a real node's apply
 * needs, and whether the node is the kind of machine the preview reached, are decided again just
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

  return async (target, request, env) => {
    const named: string = request.mode;
    if (!(convergePlayModes as readonly string[]).includes(named)) {
      refuse(`the play mode ${named} is none of ${convergePlayModes.join(', ')}`);
    }
    const { mode } = request;
    const approval = mode === 'preview' ? undefined : approvalOf(request, env);
    /** Decides whether the node may be played; before a change is kept, its stamp is not re-read. */
    const decide = (stage: 'start' | 'confirm' = 'start') => {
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
      // A test of its type started mid-apply marks the type unproven; refusing the confirm then
      // would have guard revert a change already made, so the stamp gates only what starts a play.
      if (mode === 'apply' && stage === 'start') {
        const unstamped = tools.stampGate(target.cwd, request.commit, read);
        if (unstamped !== undefined) refuse(unstamped);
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
      refuseRoleConstants(tools, target, vars.vars, ansible);
      const placement = tools.placementOf(target, request.commit);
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
      const files = join(directory, 'puni');
      const { socket, mounts, connection, confirmKeys } = setUpReach(tools, {
        ...{ read, machine, files, actor: env.actor.kind },
        applying: approval !== undefined,
      });
      if (vars.vars !== undefined) {
        // eslint-disable-next-line puni/scrubbed-writes -- the owner's Ansible variables, which hold no failure text and are written as given
        fileSystem.write(join(files, 'vars.json'), JSON.stringify(vars.vars));
      }
      const play = playerOf(tools, {
        ...{ directory, ansible, image, read, machine, files, mounts, connection, socket },
        ...{ confirmKeys, vars, commit: request.commit, telemetry: request.telemetry },
        placement,
        signal: request.signal,
        // Whether puni manages the node and the approval are decided again right before each container, and before a
        // change is kept.
        decideAgain: () => {
          if (approval !== undefined) decide();
        },
        decideBeforeConfirm: () => {
          if (approval !== undefined) decide('confirm');
        },
      });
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

/** What one node's plays share once its tree, image, machine and reach are settled. */
interface PuniPlayContext {
  readonly directory: string;
  readonly ansible: string;
  readonly image: string;
  readonly read: PuniConvergeNode;
  readonly machine: PuniAppliedMachine;
  readonly files: string;
  readonly mounts: PuniPlayReach['mounts'];
  readonly connection: PuniPlayReach['connection'];
  readonly socket: string;
  readonly confirmKeys: PuniPlayReach['confirmKeys'];
  readonly vars: ReturnType<PuniConvergePlayTools['varsOf']>;
  readonly commit: string;
  readonly telemetry: PuniConvergePlayOptions['telemetry'];
  readonly placement: PuniClusterPlacement | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly onlyRoles?: readonly string[] | undefined;
  /** Refuses, by throwing, when the node may no longer be played as it was decided. */
  readonly decideAgain: () => void;
  /** {@link decideAgain} before a change is kept. */
  readonly decideBeforeConfirm: () => void;
}

/**
 * Runs the node's playbook once: a check, or a live play whose change to SSH or the firewall is
 * kept only once confirm, run after it by its change id, has made fresh logins.
 */
function playerOf(tools: PuniConvergePlayTools, context: PuniPlayContext) {
  const { fileSystem, refuse } = tools;
  const { directory, ansible, image, read, machine, files, mounts, connection } = context;
  const { socket, confirmKeys, vars, commit, telemetry, signal, decideAgain } = context;
  const { decideBeforeConfirm } = context;
  const confirmation = fileSystem.exists(join(ansible, 'controller', 'confirm.ts'))
    ? 'bun'
    : fileSystem.exists(join(ansible, 'controller', 'confirm'))
      ? 'archive'
      : undefined;
  return async (
    how: 'check' | 'live',
    what: string,
  ): Promise<PuniConvergePlayReport & { readonly changeId: string }> => {
    if (how === 'live' && confirmation === undefined) {
      return refuse(
        'this revision has no controller confirmation program, so it cannot safely apply changes',
      );
    }
    const changeId =
      how === 'live' ? changeIdOf(read.name, `${tools.stamp()}-${commit.slice(0, 8)}`) : '';
    fileSystem.write(
      join(files, 'connection.json'),
      // eslint-disable-next-line puni/scrubbed-writes -- how the controller reaches the node, which holds no failure text
      JSON.stringify({
        ...connection,
        ...(changeId === '' ? {} : { guard_change_id: changeId }),
      }),
    );
    const onlyRoles =
      context.onlyRoles ??
      playbookRoles(fileSystem.readText(join(ansible, 'playbooks', `${read.type}.yml`)));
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
        // Every play names its roles at extra-var precedence: no inventory or host var can skip one.
        ...['--extra-vars', JSON.stringify(puniExtraVars(onlyRoles, context.placement))],
      ],
    });
    const done = await tools.runContainer(read.name, argv, directory, signal, decideAgain);
    const log = tools.writeLog(read.name, what, done);
    if (done.kind === 'unstarted') return refuse(`docker could not start; see ${log}`);
    const report = readPlayReport(read.name, done, { commit, varsSha256: vars.sha256 });
    const unkept =
      changeId === ''
        ? undefined
        : await keptOrWhy({
            container: { image, node: read.name, ansible, files, mounts },
            play: {
              alias: read.ssh,
              changeId,
              agent: socket !== '',
              ...confirmKeys,
              ...(confirmation === undefined ? {} : { confirmation }),
            },
            playFailed: report.failed !== undefined,
            beforeConfirm: decideBeforeConfirm,
            run: (confirm) =>
              tools.runContainer(read.name, confirm, directory, signal, () => undefined),
            log: (confirmed) => tools.writeLog(read.name, `${what}-confirm`, confirmed),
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
      changeId,
    };
  };
}

/**
 * A live apply of a test VM's playbook through guard, with no converge run or approval: the
 * apply `puni dash ops vm test` makes. It refuses, before and again just before each container, any
 * node that is not a test machine of the test VMs' inventory reached straight at loopback, so it
 * never reaches a real node; a test VM of any type, agentproxy too, holds no owner's secret.
 */
export function createTestVmApply(tools: PuniConvergePlayTools) {
  const { processRunner, fileSystem, refuse } = tools;
  return async (
    target: PuniConvergeTarget,
    request: PuniTestApplyRun,
    env: PuniServiceCallEnv,
  ): Promise<PuniConvergePlayReport & { readonly changeId: string; readonly image: string }> => {
    const decide = () => {
      if (target.inventory !== 'test-vms') {
        refuse(
          `${target.node} is not named from the test VMs' inventory; only a test VM is applied without a converge run`,
        );
      }
      const read = tools.node(target);
      if (!read.isTestMachine)
        refuse(
          `${read.name} is not a test machine; only a test VM is applied without a converge run`,
        );
      if (read.addressRefusal !== undefined) refuse(read.addressRefusal);
      return read;
    };
    const first = decide();
    const vars = tools.varsOf(target);
    return tools.withTree(target.cwd, request.commit, async (directory, ansible) => {
      refuseRoleConstants(tools, target, vars.vars, ansible);
      const placement = tools.placementOf(target, request.commit);
      const { roles } = request;
      if (roles !== undefined) {
        const run = playbookRoles(
          fileSystem.readText(join(ansible, 'playbooks', `${first.type}.yml`)),
        );
        const unknown = roles.filter((role) => !run.includes(role));
        if (roles.length === 0 || unknown.length > 0) {
          refuse(
            `an apply limited to roles names ${roles.length === 0 ? 'none' : unknown.join(', ')}, not roles the ${first.type} playbook runs (${run.join(', ')})`,
          );
        }
      }
      const image = ensureImage(
        { processRunner, fileSystem },
        'puni-ansible-controller',
        join(ansible, 'controller'),
      );
      const read = decide();
      const pinned = tools.machineOf(read, target.inventory);
      if ('refused' in pinned) return refuse(pinned.refused);
      const files = join(directory, 'puni');
      const reach = setUpReach(tools, {
        ...{ read, machine: pinned.machine, files, actor: env.actor.kind },
        applying: true,
      });
      if (vars.vars !== undefined) {
        // eslint-disable-next-line puni/scrubbed-writes -- the test VM's Ansible variables, which hold no failure text and are written as given
        fileSystem.write(join(files, 'vars.json'), JSON.stringify(vars.vars));
      }
      const play = playerOf(tools, {
        ...{ directory, ansible, image, read, machine: pinned.machine, files, vars },
        ...{ mounts: reach.mounts, connection: reach.connection, socket: reach.socket },
        ...{ confirmKeys: reach.confirmKeys, commit: request.commit, telemetry: request.telemetry },
        placement,
        signal: request.signal,
        onlyRoles: roles,
        decideAgain: () => {
          decide();
        },
        decideBeforeConfirm: () => {
          decide();
        },
      });
      return { ...(await play('live', 'test-apply')), image };
    });
  };
}
