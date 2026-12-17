import { driftOf } from './verify-upkeep';
import { isAbsolute, resolve } from 'node:path';
import {
  type PuniCheckoutFilesResource,
  explainDefect,
  type PuniRepositoryRegistryResource,
} from '@puni-monorepo/shared-checkout';
import {
  defectCall,
  defectToolUnstarted,
  type PuniServiceCallEnv,
  refuseCall,
  serviceOf,
  unlessStopped,
} from '@puni-monorepo/shared-service';
import {
  type PuniWorkflowAnswer,
  type PuniWorkflowCatalog,
  PuniWorkflowRefused,
} from '@puni-monorepo/shared-workflow';
import { ansibleDirectoryOf } from './ansible-directory';
import type { PuniCertificatesResource } from './certificates';
import type { PuniAttachedProcessExited } from '@puni-monorepo/shared-command';
import { type PuniConvergeHost, refusalToApply } from '@puni-monorepo/shared-converge';
import type {
  PuniConvergeControllerResource,
  PuniOpsConvergeInput,
  PuniOpsConvergeOutcome,
  PuniOpsProbed,
  PuniOpsVerifyInput,
  PuniOpsVerifyOutcome,
  PuniConvergeRunStatus,
  PuniNodeInventoryResource,
  PuniOpsNode,
  PuniOpsNodeListInput,
  PuniOpsNodeListOutcome,
  PuniK9sSessions,
  PuniNodeShell,
  PuniNodeShellOutcome,
  PuniTestVmsResource,
  PuniOpsServicesBesideTestServices,
  PuniInfraTestRecordsResource,
} from './contract';
import { testNodeTypes } from './infra-test-types';
import {
  PuniAnsibleMissing,
  PuniCaseFileInvalid,
  PuniInfraTestFileMissing,
  PuniTestVmFailed,
  PuniTelemetryCollectorMissing,
  PuniConvergeRefused,
  PuniNodeTypeMissing,
  PuniNodeUnknown,
  opsDefects,
} from './failures';
import { nodeTypes, typeInName } from './nodes';
import { describeCause } from '@puni-monorepo/shared-failures';

function answerShell(outcome: PuniNodeShellOutcome): PuniAttachedProcessExited {
  const ran = unlessStopped(outcome);
  if (ran.kind === 'exited') return ran;
  return defectToolUnstarted('ssh', ran.reason);
}

function runStatusOf(answer: PuniWorkflowAnswer): PuniConvergeRunStatus {
  switch (answer.status) {
    case 'done': {
      const filed = answer.outputs['filed'];
      if (
        typeof filed !== 'object' ||
        filed === null ||
        !('path' in filed) ||
        typeof filed.path !== 'string' ||
        filed.path === ''
      )
        return defectCall('the completed converge run returned no published receipt');
      return { status: 'done', receipt: filed.path };
    }
    case 'needs_agent': {
      const ticket = answer.tasks.find((task) => task.task === 'approve');
      const input: unknown = ticket?.input;
      const digest =
        typeof input === 'object' &&
        input !== null &&
        'digest' in input &&
        typeof input.digest === 'string'
          ? input.digest
          : '';
      return { status: 'waiting', digest, pause: ticket?.pause ?? '' };
    }
    case 'failed':
    case 'blocked':
      return { status: answer.status, task: answer.task, reason: answer.reason };
  }
}

/** A certificate call's output, or its failure refused. */
function certified<Output>(work: () => Output): Promise<{ readonly output: Output }> {
  try {
    return Promise.resolve({ output: work() });
  } catch (caught) {
    return refuseCall(describeCause(caught));
  }
}

async function converging<Output>(work: () => Promise<Output>): Promise<Output> {
  try {
    return await work();
  } catch (caught) {
    if (
      caught instanceof PuniNodeUnknown ||
      caught instanceof PuniNodeTypeMissing ||
      caught instanceof PuniTelemetryCollectorMissing ||
      caught instanceof PuniConvergeRefused ||
      caught instanceof PuniWorkflowRefused
    ) {
      return refuseCall(caught.message, caught);
    }
    if (
      caught instanceof PuniAnsibleMissing ||
      caught instanceof PuniCaseFileInvalid ||
      caught instanceof PuniInfraTestFileMissing ||
      caught instanceof PuniTestVmFailed
    ) {
      return defectCall(caught.message, caught);
    }
    const reason = explainDefect(caught, opsDefects);
    if (reason === undefined) throw caught;
    return defectCall(reason, caught);
  }
}

/**
 * The service of every `puni dash ops` command. `puni dash ops k9s` is the entry createK9sSessions
 * makes, handed in as `k9sSessions`; the rest but `puni dash ops services`, which the module adds
 * from createTestServicesCommands, are made here.
 */
export function createOpsServices({
  nodeShell,
  nodeInventory,
  dashOpsConvergeHost: convergeHost,
  convergeController,
  testVms,
  certificates,
  workflowCatalog,
  checkoutRegistry,
  checkoutFiles,
  infraTestRecords,
  k9sSessions,
}: {
  readonly infraTestRecords: PuniInfraTestRecordsResource;
  readonly k9sSessions: PuniK9sSessions;
  readonly nodeShell: PuniNodeShell;
  readonly nodeInventory: PuniNodeInventoryResource;
  readonly dashOpsConvergeHost: PuniConvergeHost;
  readonly convergeController: PuniConvergeControllerResource;
  readonly testVms: PuniTestVmsResource;
  readonly certificates: PuniCertificatesResource;
  readonly workflowCatalog: PuniWorkflowCatalog;
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
  readonly checkoutFiles: PuniCheckoutFilesResource;
}): PuniOpsServicesBesideTestServices {
  const converge = async (
    input: PuniOpsConvergeInput,
    env: PuniServiceCallEnv,
  ): Promise<PuniOpsConvergeOutcome> => {
    const root = env.workspace.root;
    const vars =
      input.vars === undefined || isAbsolute(input.vars) ? input.vars : resolve(root, input.vars);
    const target = {
      node: input.node,
      inventory: input.testVms ? ('test-vms' as const) : ('records' as const),
      cwd: root,
      ...(vars === undefined ? {} : { vars }),
    };
    const endpoint = await convergeHost.collector(env);
    const node = await convergeHost.node(target, env);
    if (!input.apply) {
      const commit = await convergeHost.pin(target, env);
      const report = await convergeHost.play(
        target,
        { mode: 'preview', commit, telemetry: { endpoint } },
        env,
      );
      if (report.failed !== undefined) return defectCall(`the preview failed: ${report.failed}`);
      return {
        kind: 'previewed',
        node: node.name,
        changed: report.changed,
        digest: report.digest,
        log: report.log,
      };
    }
    const refusal = refusalToApply(node, { actor: env.actor.kind, given: input.yes });
    if (refusal !== undefined) return refuseCall(refusal);
    // A real node is applied only at a tree whose test of its type has passed: refused here, before
    // any run starts, and again by the controller before each container of the apply.
    const unstamped = convergeController.stampGate(root, await convergeHost.pin(target, env), node);
    if (unstamped !== undefined) return refuseCall(unstamped);
    const workflow = (await workflowCatalog.list(env)).find(({ name }) => name === 'converge');
    if (workflow === undefined) return defectCall('this host lists no converge workflow');
    const state =
      input.state === undefined ? convergeController.newRunState(root) : resolve(root, input.state);
    const inputs = {
      node: target.node,
      inventory: target.inventory,
      ...(vars === undefined ? {} : { vars }),
    };
    let answer = await workflow.start({ inputs, env, state });
    let run = runStatusOf(answer);
    if (run.status === 'waiting' && input.yes) {
      if (env.actor.kind !== 'person') {
        run = {
          ...run,
          yesIgnored: `approve is a person's task, and the caller is not a person (${env.actor.kind})`,
        };
      } else if (node.isTestMachine) {
        answer = await workflow.submit(env, {
          state,
          task: 'approve',
          reply: { digest: run.digest, given: true },
        });
        run = runStatusOf(answer);
      } else {
        run = {
          ...run,
          yesIgnored: `${node.name} is a real node, so a person approves its preview by its digest`,
        };
      }
    }
    return { kind: 'ran', node: node.name, state, run };
  };
  const verifyTarget = async (
    input: PuniOpsVerifyInput,
    env: PuniServiceCallEnv,
    pinned: string | undefined,
  ) => {
    const root = env.workspace.root;
    const vars =
      input.vars === undefined || isAbsolute(input.vars) ? input.vars : resolve(root, input.vars);
    const target = {
      node: input.node,
      inventory: input.inventory,
      cwd: root,
      ...(vars === undefined ? {} : { vars }),
    };
    const telemetry = { endpoint: await convergeHost.collector(env) };
    const node = await convergeHost.node(target, env);
    return { target, telemetry, node, commit: pinned ?? (await convergeHost.pin(target, env)) };
  };
  const probe = async (
    input: PuniOpsVerifyInput,
    env: PuniServiceCallEnv,
    pinned: string,
  ): Promise<PuniOpsProbed> => {
    const { target, telemetry, node, commit } = await verifyTarget(input, env, pinned);
    const checked = await convergeController.verify(target, { commit, telemetry }, env);
    const { readout } = checked;
    return {
      node: node.name,
      cases: readout.cases,
      inventory: readout.inventory,
      ...(readout.failed === undefined ? {} : { failed: readout.failed }),
      log: checked.log,
    };
  };
  const verify = async (
    input: PuniOpsVerifyInput,
    env: PuniServiceCallEnv,
    pinned?: string,
  ): Promise<PuniOpsVerifyOutcome> => {
    const { target, telemetry, node, commit } = await verifyTarget(input, env, pinned);
    const preview = await convergeHost.play(target, { mode: 'preview', commit, telemetry }, env);
    const checked = await convergeController.verify(target, { commit, telemetry }, env);
    const { readout } = checked;
    const { drift, upkeep } = driftOf(preview.changed);
    // Each phase reads the vars file and the machine pin itself: they must have read the same.
    const failed =
      readout.failed ??
      (checked.varsSha256 !== preview.varsSha256
        ? 'the vars file changed between the preview and the probes'
        : JSON.stringify(checked.machine) !== JSON.stringify(preview.machine)
          ? 'the pinned machine changed between the preview and the probes'
          : undefined);
    const justRight =
      preview.failed === undefined &&
      drift.length === 0 &&
      failed === undefined &&
      readout.cases.every((one) => one.passed) &&
      readout.inventory.every((one) => one.passed);
    return {
      node: node.name,
      justRight,
      preview: {
        changed: drift,
        upkeep,
        ...(preview.failed === undefined ? {} : { failed: preview.failed }),
        log: preview.log,
      },
      cases: readout.cases,
      inventory: readout.inventory,
      ...(failed === undefined ? {} : { failed }),
      scenarios: checked.scenarios,
      log: checked.log,
    };
  };
  /** The inventory's nodes, as `puni dash ops node list` shows them. */
  const listNodes = (
    { inventory }: PuniOpsNodeListInput,
    env: PuniServiceCallEnv,
  ): PuniOpsNodeListOutcome => {
    const records = (): readonly PuniOpsNode[] => {
      const found = checkoutRegistry.resolve(
        checkoutRegistry.locate(env.workspace.root),
        'system-records',
      );
      return nodeInventory.list(checkoutFiles.open(found.root, found.type));
    };
    const nodes =
      inventory === 'test-vms' ? nodeInventory.listTestVms(testVms.directory()) : records();
    return {
      inventory,
      nodes: nodes.map((node) => ({
        name: node.name,
        ...(node.type === undefined ? {} : { type: node.type }),
        ...(node.puniManagedFrom === undefined ? {} : { puniManagedFrom: node.puniManagedFrom }),
      })),
    };
  };
  return {
    'dash ops vm test': {
      name: 'dash ops vm test',
      run: async ({ input, env }) => ({
        output: await converging(() =>
          testNodeTypes(
            {
              ...{ infraTestRecords, convergeController, convergeHost, testVms },
              ...{ checkoutRegistry, checkoutFiles },
              verify: (input, env, commit) => verify(input, env, commit),
              probe: (input, env, commit) => probe(input, env, commit),
            },
            input,
            env,
          ),
        ),
      }),
    },
    'dash ops node list': {
      name: 'dash ops node list',
      run: async ({ input, env }) => ({
        output: await converging(() => Promise.resolve(listNodes(input, env))),
      }),
    },
    'dash ops node ssh': serviceOf('dash ops node ssh', (root, input) =>
      answerShell(nodeShell.open(root, input.node, input.command)),
    ),
    'dash ops k3s': serviceOf('dash ops k3s', (root, input) =>
      answerShell(nodeShell.runKubectl(root, input.args)),
    ),
    'dash ops k9s': k9sSessions,
    'dash ops node converge': {
      name: 'dash ops node converge',
      run: async ({ input, env }) => ({ output: await converging(() => converge(input, env)) }),
    },
    'dash ops node verify': {
      name: 'dash ops node verify',
      run: async ({ input, env }) => ({ output: await converging(() => verify(input, env)) }),
    },
    'dash ops vm up': {
      name: 'dash ops vm up',
      run: async ({ input, env }) => {
        const type = typeInName(input.name);
        if (type === undefined || !(nodeTypes as readonly string[]).includes(type)) {
          return refuseCall(
            `${input.name} is not a test VM name: a letter, a number, a node type (${nodeTypes.join(', ')}) and a number, such as t1bast1`,
          );
        }
        const ansible = await converging(() =>
          Promise.resolve(ansibleDirectoryOf(checkoutRegistry, checkoutFiles, env.workspace.root)),
        );
        try {
          await testVms.up(ansible, input.name, input.port);
        } catch (caught) {
          return defectCall(describeCause(caught), caught);
        }
        return { output: { directory: testVms.directory() } };
      },
    },
    'dash ops vm down': {
      name: 'dash ops vm down',
      run: async ({ input }) => {
        const { target } = input;
        const removed = await converging(() =>
          Promise.resolve().then(() => {
            if ('all' in target) return testVms.downAll();
            testVms.down(target.name);
            return [target.name];
          }),
        );
        return { output: { removed } };
      },
    },
    'dash ops certs ca': {
      name: 'dash ops certs ca',
      run: ({ input }) => certified(() => certificates.makeAuthority(input.authority)),
    },
    'dash ops certs issue': {
      name: 'dash ops certs issue',
      run: ({ input }) => certified(() => certificates.issue(input)),
    },
  };
}
