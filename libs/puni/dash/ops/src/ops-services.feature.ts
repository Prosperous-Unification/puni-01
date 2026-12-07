import { isAbsolute, resolve } from 'node:path';
import {
  type PuniCheckoutFilesResource,
  explainDefect,
  type PuniRepositoryRegistryResource,
} from '@puni-monorepo/shared-checkout';
import {
  defectCall,
  type PuniServiceCallEnv,
  refuseCall,
  type PuniServiceTable,
  serviceOf,
} from '@puni-monorepo/shared-service';
import {
  type PuniWorkflowAnswer,
  type PuniWorkflowCatalog,
  PuniWorkflowRefused,
} from '@puni-monorepo/shared-workflow';
import { ansibleDirectoryOf } from './ansible-directory';
import type { PuniCertificatesResource } from './certificates';
import type {
  PuniConvergeControllerResource,
  PuniConvergeHost,
  PuniOpsConvergeInput,
  PuniOpsConvergeOutcome,
  PuniConvergeRunStatus,
  PuniNodeShell,
  PuniNodeShellOutcome,
  PuniOpsCommandSignatures,
  PuniRemoteShellExited,
  PuniTestVmsResource,
} from './contract';
import {
  PuniAnsibleMissing,
  PuniTelemetryCollectorMissing,
  PuniConvergeRefused,
  PuniNodeTypeMissing,
  PuniNodeUnknown,
  opsDefects,
} from './failures';
import { nodeTypes, typeInName } from './nodes';

/**
 * The remote exit of `outcome`. A refused command line is thrown as `PuniServiceCallRefused`; a defective
 * records repository, or an `ssh` that could not start, as `PuniServiceCallDefective`.
 */
function answerShell(outcome: PuniNodeShellOutcome): PuniRemoteShellExited {
  switch (outcome.kind) {
    case 'exited':
      return outcome;
    case 'unstarted':
      return defectCall(`ssh could not start: ${outcome.reason}`);
    case 'refused':
      return refuseCall(outcome.reason);
    case 'defective':
      return defectCall(outcome.reason);
  }
}

/**
 * Where the run `answer` stands, for `ops converge`: a run paused at `approve` is `waiting` for
 * the digest its ticket names.
 */
function runStatusOf(answer: PuniWorkflowAnswer): PuniConvergeRunStatus {
  switch (answer.status) {
    case 'done':
      return { status: 'done' };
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

/**
 * What `work` answers. A node the inventory does not name, a node with no type, a host with no
 * collector, a step converge refuses and a refused workflow are thrown as `PuniServiceCallRefused`; a defective inventory or
 * repository as `PuniServiceCallDefective`. Anything else propagates.
 */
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
    if (caught instanceof PuniAnsibleMissing) return defectCall(caught.message, caught);
    const reason = explainDefect(caught, opsDefects);
    if (reason === undefined) throw caught;
    return defectCall(reason, caught);
  }
}

/**
 * The services of the ops group. `dash ops ssh` opens the node's shell or runs a command there,
 * and `dash ops k3s` runs `kubectl` on the k3s node, each attached to this terminal from the
 * call's workspace root and answering the remote exit code. `dash ops converge` previews the
 * node's playbook. With `apply` it starts the `converge` workflow. With `yes` too, it approves
 * the preview, but only when the node is a test machine and the caller is a person; otherwise it
 * says why it did not. `dash ops vm up` and `vm down` start and remove test VMs; a VM that fails
 * to start is one error line (exit 1). `dash ops certs ca` and `certs issue` make a certificate
 * authority and the certificates it signs; a refused one is one error line (exit 2).
 */
export function createOpsServices({
  nodeShell,
  dashOpsConvergeHost: convergeHost,
  convergeController,
  testVms,
  certificates,
  workflowCatalog,
  checkoutRegistry,
  checkoutFiles,
}: {
  readonly nodeShell: PuniNodeShell;
  readonly dashOpsConvergeHost: PuniConvergeHost;
  readonly convergeController: PuniConvergeControllerResource;
  readonly testVms: PuniTestVmsResource;
  readonly certificates: PuniCertificatesResource;
  readonly workflowCatalog: PuniWorkflowCatalog;
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
  readonly checkoutFiles: PuniCheckoutFilesResource;
}): PuniServiceTable<PuniOpsCommandSignatures> {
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
    const workflow = (await workflowCatalog.list(env)).find(({ name }) => name === 'converge');
    if (workflow === undefined) return defectCall('this host lists no converge workflow');
    const state =
      input.state === undefined
        ? convergeController.newRunState(node.name)
        : resolve(root, input.state);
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
      } else if (node.test) {
        answer = await workflow.submit(env, {
          state,
          task: 'approve',
          reply: { digest: run.digest },
        });
        run = runStatusOf(answer);
      } else {
        run = { ...run, yesIgnored: `${node.name} is not a test machine, so a person approves it` };
      }
    }
    return { kind: 'ran', node: node.name, state, run };
  };
  return {
    'dash ops ssh': serviceOf('dash ops ssh', (root, input) =>
      answerShell(nodeShell.open(root, input.node, input.command)),
    ),
    'dash ops k3s': serviceOf('dash ops k3s', (root, input) =>
      answerShell(nodeShell.runKubectl(root, input.args)),
    ),
    'dash ops converge': {
      name: 'dash ops converge',
      run: async ({ input, env }) => ({ output: await converging(() => converge(input, env)) }),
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
          testVms.up(ansible, input.name, input.port);
        } catch (caught) {
          return defectCall(caught instanceof Error ? caught.message : String(caught), caught);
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
      run: ({ input }) => {
        try {
          return Promise.resolve({ output: certificates.makeAuthority(input.authority) });
        } catch (caught) {
          return refuseCall(caught instanceof Error ? caught.message : String(caught));
        }
      },
    },
    'dash ops certs issue': {
      name: 'dash ops certs issue',
      run: ({ input }) => {
        try {
          return Promise.resolve({ output: certificates.issue(input) });
        } catch (caught) {
          return refuseCall(caught instanceof Error ? caught.message : String(caught));
        }
      },
    },
  };
}
