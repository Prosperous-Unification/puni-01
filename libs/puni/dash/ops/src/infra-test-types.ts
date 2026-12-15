import { join } from 'node:path';
import type {
  PuniCheckoutFilesResource,
  PuniRepositoryRegistryResource,
} from '@puni-monorepo/shared-checkout';
import type { PuniConvergeHost } from '@puni-monorepo/shared-converge';
import type { PuniServiceCallEnv } from '@puni-monorepo/shared-service';
import { ansibleDirectoryOf } from './ansible-directory';
import { joinCaseFiles } from './case-files';
import type {
  PuniConvergeControllerResource,
  PuniInfraTestRecordsResource,
  PuniOpsTestInput,
  PuniOpsTestOutcome,
  PuniOpsProbed,
  PuniOpsVerifyInput,
  PuniOpsVerifyOutcome,
  PuniTestVmsResource,
} from './contract';
import { PuniConvergeRefused } from './failures';
import { quickBreaks } from './infra-test-breaks';
import { testNodeType } from './infra-test-run';
import { quickBase } from './infra-tests';
import { nodeTypes, type PuniNodeType, testVmNameOf, testVmPortOf } from './nodes';
import { filledTestVars, testVarsPath } from './test-vars';
import { caseFilePath, type PuniCaseScope, readCaseFile } from './verify-cases';

/** What `puni dash ops vm test` needs of the ops services beside its own records. */
export interface PuniInfraTestServiceTools {
  readonly infraTestRecords: PuniInfraTestRecordsResource;
  readonly convergeController: PuniConvergeControllerResource;
  readonly convergeHost: PuniConvergeHost;
  readonly testVms: PuniTestVmsResource;
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
  readonly checkoutFiles: PuniCheckoutFilesResource;
  /** A verify, and a probes-only one, each of the test's own commit. */
  readonly verify: (
    input: PuniOpsVerifyInput,
    env: PuniServiceCallEnv,
    commit: string,
  ) => Promise<PuniOpsVerifyOutcome>;
  readonly probe: (
    input: PuniOpsVerifyInput,
    env: PuniServiceCallEnv,
    commit: string,
  ) => Promise<PuniOpsProbed>;
}

/**
 * Tests each type ({@link testNodeType}) and stamps it, failed as it starts. A quick test finds every
 * type's base and breaks ({@link quickBreaks}) first, refusing before any VM starts.
 */
export async function testNodeTypes(
  tools: PuniInfraTestServiceTools,
  input: PuniOpsTestInput,
  env: PuniServiceCallEnv,
): Promise<PuniOpsTestOutcome> {
  const { infraTestRecords, convergeController, convergeHost, testVms } = tools;
  const { checkoutRegistry, checkoutFiles, verify, probe } = tools;
  const root = env.workspace.root;
  const ansible = ansibleDirectoryOf(checkoutRegistry, checkoutFiles, root);
  // The stamp is for one committed tree: the playbooks the test applies, the cases it judges by.
  const commit = convergeController.pin(root);
  const tree = convergeController.treeOf(root, commit);
  const endpoint = await convergeHost.collector(env);
  const read = (path: string) => infraTestRecords.readAnsibleFile(ansible, path);
  const caseFileOf = (scope: PuniCaseScope) =>
    readCaseFile(caseFilePath(scope), read(caseFilePath(scope)), scope);
  const fileOf = (type: PuniNodeType) => joinCaseFiles(caseFileOf('common'), caseFileOf(type));
  // A quick test compares against each type's last passing full test: every base is found, or
  // the test refuses, before any VM starts.
  const quick = new Map<
    PuniNodeType,
    { readonly base: string; readonly selected: string; readonly only: ReadonlySet<string> }
  >();
  if (input.quick) {
    for (const type of input.types) {
      const base = quickBase(
        type,
        infraTestRecords.stampPath(type, 'full'),
        infraTestRecords.stampText(type, 'full'),
      );
      if ('problem' in base) throw new PuniConvergeRefused({ details: { reason: base.problem } });
      const file = fileOf(type);
      const picked = quickBreaks(
        file,
        type,
        convergeController.changedSince(root, base.commit, commit),
        nodeTypes,
      );
      const breakable = file.cases.filter((one) => one.break !== undefined).map((one) => one.id);
      const only = picked.every
        ? new Set(breakable)
        : new Set(breakable.filter((id) => picked.ids.has(id)));
      const selected = picked.every
        ? `every case, as ${picked.why}`
        : picked.roles.length === 0
          ? 'no case, as no role of the type changed'
          : `the cases of ${picked.roles.join(', ')}: ${String(only.size)} breaks`;
      quick.set(type, { base: base.commit, selected, only });
    }
  }
  const runs: PuniOpsTestOutcome['runs'][number][] = [];
  for (const type of input.types) {
    const quickly = quick.get(type);
    const scope = quickly === undefined ? ('full' as const) : ('quick' as const);
    const scoped = { scope, ...(quickly === undefined ? {} : { base: quickly.base }) };
    // Until this test ends, the type is unproven: one that dies leaves no earlier pass standing.
    const at = infraTestRecords.now().toISOString();
    const unended = { step: 'the test ran to its end', verdict: 'failed' as const };
    infraTestRecords.writeStamp({
      type,
      ...scoped,
      tree,
      commit,
      at,
      passed: false,
      steps: [unended],
    });
    const progress = infraTestRecords.progress(type);
    if (quickly !== undefined) {
      progress.write(`quick, against ${quickly.base.slice(0, 12)}: ${quickly.selected}`);
    }
    const target = (name: string, vars: string) => ({
      ...{ node: name, inventory: 'test-vms' as const, cwd: root, vars },
    });
    const run = await testNodeType(
      {
        testVms,
        caseFile: fileOf,
        prepare: async (path, name) => {
          if (!path.endsWith('.ts')) return testVms.runAsRoot(name, read(path));
          const done = await infraTestRecords.runScript(ansible, path, [name], `${type}-prepare`);
          return { exitCode: done.exitCode, lastError: done.lastLine || `see ${done.log}` };
        },
        writeVars: (scope, name, fixtures) => {
          const vars = filledTestVars(testVarsPath(scope), read(testVarsPath(scope)), fixtures);
          const path = join(testVms.directory(), 'vms', name, 'fixtures', 'test-vars.json');
          infraTestRecords.writePrivate(path, JSON.stringify(vars));
          return { path, vars };
        },
        apply: async (name, vars, roles) => {
          const report = await convergeController.testApply(
            target(name, vars),
            { commit, telemetry: { endpoint }, roles },
            env,
          );
          return {
            changed: report.changed,
            ...(report.failed === undefined ? {} : { failed: report.failed }),
            changeId: report.changeId,
            image: report.image,
          };
        },
        verify: (name, vars) => verify({ node: name, inventory: 'test-vms', vars }, env, commit),
        probe: (name, vars) => probe({ node: name, inventory: 'test-vms', vars }, env, commit),
        // From a tree of the tested commit, where the scenario finds the units it releases.
        runScript: (path, args, what) =>
          convergeController.withTestedTree(root, commit, (tested) =>
            infraTestRecords.runScript(tested, path, args, `${type}-${what}`),
          ),
        progress: progress.write,
        pause: (seconds) => infraTestRecords.pause(seconds),
      },
      type,
      {
        ...{ name: testVmNameOf(type), port: testVmPortOf(type), ansible },
        keep: input.keep,
        only: quickly?.only,
        size: caseFileOf(type).vm,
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
      ...{
        type,
        ...scoped,
        tree,
        commit,
        at: infraTestRecords.now().toISOString(),
        passed,
        steps,
      },
    });
    runs.push({
      ...{ ...run, passed, steps, stamp, progress: progress.path, commit, tree, scope },
      ...(quickly === undefined
        ? {}
        : { quick: { base: quickly.base, selected: quickly.selected } }),
    });
  }
  return { runs };
}
