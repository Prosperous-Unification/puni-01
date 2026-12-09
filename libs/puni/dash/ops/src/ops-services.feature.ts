import { driftOf } from './verify-upkeep';
import { isAbsolute, join, resolve } from 'node:path';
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
  type PuniServiceTable,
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
  PuniOpsVerifyInput,
  PuniOpsVerifyOutcome,
  PuniConvergeRunStatus,
  PuniNodeShell,
  PuniNodeShellOutcome,
  PuniOpsCommandSignatures,
  PuniTestVmsResource,
  PuniInfraTestRecordsResource,
  PuniOpsTestInput,
  PuniOpsTestOutcome,
} from './contract';
import { testNodeType } from './infra-test-run';
import { filledTestVars, testVarsPath } from './test-vars';
import { joinCaseFiles } from './case-files';
import { caseFilePath, type PuniCaseScope, readCaseFile } from './verify-cases';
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
import { nodeTypes, testVmNameOf, testVmPortOf, typeInName } from './nodes';
import { describeCause } from '@puni-monorepo/shared-failures';

function answerShell(outcome: PuniNodeShellOutcome): PuniAttachedProcessExited {
  const ran = unlessStopped(outcome);
  if (ran.kind === 'exited') return ran;
  return defectToolUnstarted('ssh', ran.reason);
}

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

export function createOpsServices({
  nodeShell,
  dashOpsConvergeHost: convergeHost,
  convergeController,
  testVms,
  certificates,
  workflowCatalog,
  checkoutRegistry,
  checkoutFiles,
  infraTestRecords,
}: {
  readonly infraTestRecords: PuniInfraTestRecordsResource;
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
    const refusal = refusalToApply(node, { actor: env.actor.kind, given: input.yes });
    if (refusal !== undefined) return refuseCall(refusal);
    // A real node is applied only at a tree whose test of its type has passed: refused here, before
    // any run starts, and again by the controller before each container of the apply.
    const unstamped = convergeController.stampGate(root, await convergeHost.pin(target, env), node);
    if (unstamped !== undefined) return refuseCall(unstamped);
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
  const verify = async (
    input: PuniOpsVerifyInput,
    env: PuniServiceCallEnv,
  ): Promise<PuniOpsVerifyOutcome> => {
    const root = env.workspace.root;
    const vars =
      input.vars === undefined || isAbsolute(input.vars) ? input.vars : resolve(root, input.vars);
    const target = {
      node: input.node,
      inventory: input.inventory,
      cwd: root,
      ...(vars === undefined ? {} : { vars }),
    };
    const endpoint = await convergeHost.collector(env);
    const node = await convergeHost.node(target, env);
    const commit = await convergeHost.pin(target, env);
    const telemetry = { endpoint };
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
  const test = async (
    input: PuniOpsTestInput,
    env: PuniServiceCallEnv,
  ): Promise<PuniOpsTestOutcome> => {
    const root = env.workspace.root;
    const ansible = ansibleDirectoryOf(checkoutRegistry, checkoutFiles, root);
    // The stamp is for one committed tree: the playbooks the test applies, the cases it judges by.
    const commit = convergeController.pin(root);
    const tree = convergeController.treeOf(root, commit);
    const endpoint = await convergeHost.collector(env);
    const read = (path: string) => infraTestRecords.readAnsibleFile(ansible, path);
    const caseFileOf = (scope: PuniCaseScope) =>
      readCaseFile(caseFilePath(scope), read(caseFilePath(scope)), scope);
    const runs: PuniOpsTestOutcome['runs'][number][] = [];
    for (const type of input.types) {
      // Until this test ends, the type is unproven: one that dies leaves no earlier pass standing.
      const at = infraTestRecords.now().toISOString();
      const unended = { step: 'the test ran to its end', verdict: 'failed' as const };
      infraTestRecords.writeStamp({ type, tree, commit, at, passed: false, steps: [unended] });
      const progress = infraTestRecords.progress(type);
      const target = (name: string, vars: string) => ({
        ...{ node: name, inventory: 'test-vms' as const, cwd: root, vars },
      });
      const run = await testNodeType(
        {
          testVms,
          caseFile: (scope) => joinCaseFiles(caseFileOf('common'), caseFileOf(scope)),
          readAnsibleFile: read,
          writeVars: (scope, name, fixtures) => {
            const vars = filledTestVars(testVarsPath(scope), read(testVarsPath(scope)), fixtures);
            const path = join(testVms.directory(), 'vms', name, 'fixtures', 'test-vars.json');
            infraTestRecords.writePrivate(path, JSON.stringify(vars));
            return { path, vars };
          },
          apply: async (name, vars) => {
            const report = await convergeController.testApply(
              target(name, vars),
              { commit, telemetry: { endpoint } },
              env,
            );
            return {
              changed: report.changed,
              ...(report.failed === undefined ? {} : { failed: report.failed }),
              changeId: report.changeId,
              image: report.image,
            };
          },
          verify: (name, vars) => verify({ node: name, inventory: 'test-vms', vars }, env),
          runScript: (path, args, what) =>
            infraTestRecords.runScript(ansible, path, args, `${type}-${what}`),
          progress: progress.write,
        },
        type,
        {
          ...{ name: testVmNameOf(type), port: testVmPortOf(type), ansible },
          keep: input.keep,
        },
      );
      // infra/ansible changed while the test ran: the stamp would name a tree it did not test.
      const moved = convergeController.treeOf(root, convergeController.pin(root)) !== tree;
      const steps = moved
        ? [
            ...run.steps,
            {
              step: 'infra/ansible stayed at the tree tested',
              verdict: 'failed' as const,
              detail: `infra/ansible changed from ${commit.slice(0, 12)} while the test ran`,
            },
          ]
        : run.steps;
      const passed = run.passed && !moved;
      const stamp = infraTestRecords.writeStamp({
        ...{ type, tree, commit, at: infraTestRecords.now().toISOString(), passed, steps },
      });
      runs.push({ ...run, passed, steps, stamp, progress: progress.path, commit, tree });
    }
    return { runs };
  };
  return {
    'dash ops test': {
      name: 'dash ops test',
      run: async ({ input, env }) => ({ output: await converging(() => test(input, env)) }),
    },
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
    'dash ops verify': {
      name: 'dash ops verify',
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
          testVms.up(ansible, input.name, input.port);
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
      run: ({ input }) => {
        try {
          return Promise.resolve({ output: certificates.makeAuthority(input.authority) });
        } catch (caught) {
          return refuseCall(describeCause(caught));
        }
      },
    },
    'dash ops certs issue': {
      name: 'dash ops certs issue',
      run: ({ input }) => {
        try {
          return Promise.resolve({ output: certificates.issue(input) });
        } catch (caught) {
          return refuseCall(describeCause(caught));
        }
      },
    },
  };
}
