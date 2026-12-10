import type { PuniOpsVerifyOutcome, PuniTestVmsResource } from './contract';
import type { PuniInfraTestStep } from './infra-tests';
import type { PuniNodeType } from './nodes';
import { driftOf } from './verify-upkeep';
import { breakBatches } from './infra-test-breaks';
import type { PuniCaseFile, PuniVerifyCase } from './verify-cases';

/**
 * A scenario's argument: `{{ vm }}` (the test VM's name), `{{ first_change_id }}` (the change id
 * of the apply that first converged it), `{{ controller_image }}`, `{{ NAME }}` or
 * `{{ NAME[N] }}` (a top-level value of the test vars, or an item of a list one), or plain text.
 */
export const scenarioArgumentPattern = /^\{\{ ([a-z_][a-z0-9_]*)(?:\[(\d+)\])? \}\}$/u;

/** A live apply of a test VM through guard, as `puni dash ops test` makes it. */
interface PuniTestApplied {
  readonly changed: readonly string[];
  readonly failed?: string | undefined;
  readonly changeId: string;
  readonly image: string;
}

/** A script run to its end, and where its whole output is. */
export interface PuniScriptRun {
  readonly exitCode: number | null;
  readonly lastLine: string;
  readonly log: string;
}

/** What `puni dash ops test` needs of the rest of puni to test one type on one test VM. */
export interface PuniInfraTestTools {
  readonly testVms: Pick<PuniTestVmsResource, 'up' | 'down' | 'names' | 'runAsRoot' | 'fixtures'>;
  /** The common case file joined with the type's, read from the checkout's infra/ansible. */
  readonly caseFile: (type: PuniNodeType) => PuniCaseFile;
  /** A file of the checkout's infra/ansible, by its path there. */
  readonly readAnsibleFile: (path: string) => string;
  /** The type's test vars, filled from one VM's fixtures, written where the plays read them. */
  readonly writeVars: (
    type: PuniNodeType,
    name: string,
    fixtures: Readonly<Record<string, string>>,
  ) => { readonly path: string; readonly vars: Readonly<Record<string, unknown>> };
  readonly apply: (name: string, varsPath: string) => Promise<PuniTestApplied>;
  readonly verify: (name: string, varsPath: string) => Promise<PuniOpsVerifyOutcome>;
  /** Runs a script of `infra/ansible`, by its path there, on this machine. */
  readonly runScript: (
    path: string,
    args: readonly string[],
    what: string,
  ) => Promise<PuniScriptRun>;
  readonly progress: (line: string) => void;
}

/** One type's test: its VM, the steps it ran, and whether every one passed. */
export interface PuniInfraTestRun {
  readonly type: PuniNodeType;
  readonly vm: string;
  readonly passed: boolean;
  readonly steps: readonly PuniInfraTestStep[];
  readonly kept: boolean;
}

/** Why a command run as root on the VM did not succeed, by its exit and last line of error. */
const ranWhy = (done: { readonly exitCode: number | null; readonly lastError: string }) =>
  `exit ${String(done.exitCode)}: ${done.lastError}`;

const failedCasesOf = (outcome: PuniOpsVerifyOutcome) =>
  outcome.cases.filter((one) => !one.passed).map((one) => one.id);

/** Why a verify that should pass did not: its failed cases, lists, preview and play. */
function notJustRight(outcome: PuniOpsVerifyOutcome): string {
  const lists = outcome.inventory.filter((one) => !one.passed).map((one) => one.list);
  return [
    ...(outcome.preview.failed === undefined ? [] : [`the preview failed`]),
    ...(outcome.preview.changed.length === 0
      ? []
      : [`the preview would change ${outcome.preview.changed.join('; ')}`]),
    ...failedCasesOf(outcome).map((id) => `${id} fails`),
    ...lists.map((list) => `inventory ${list} fails`),
    ...(outcome.failed === undefined ? [] : [outcome.failed]),
  ].join(', ');
}

/** A scenario's arguments, each `{{ NAME }}` filled; an unknown name fails loudly. */
export function scenarioArguments(
  args: readonly string[],
  values: {
    readonly vm: string;
    readonly firstChangeId: string;
    readonly image: string;
    readonly vars: Readonly<Record<string, unknown>>;
  },
): readonly string[] | { readonly problem: string } {
  const out: string[] = [];
  for (const arg of args) {
    const matched = scenarioArgumentPattern.exec(arg);
    if (matched === null) {
      out.push(arg);
      continue;
    }
    const [, name = '', index] = matched;
    const named: Readonly<Record<string, unknown>> = {
      ...values.vars,
      vm: values.vm,
      first_change_id: values.firstChangeId,
      controller_image: values.image,
    };
    const whole = named[name];
    const value =
      index === undefined || !Array.isArray(whole) ? whole : (whole[Number(index)] as unknown);
    if (typeof value !== 'string' || (index !== undefined && !Array.isArray(whole))) {
      return { problem: `${arg} names nothing the test has as text` };
    }
    out.push(value);
  }
  return out;
}

/**
 * Tests one node type on a fresh test VM `name`: prepares it, applies its playbook through guard,
 * applies again (nothing may change but upkeep), verifies it just right, then runs the cases'
 * breaks in the batches {@link breakBatches} makes: a batch's breaks run, a verify must fail on
 * exactly its cases, an apply repairs them and a verify finds it just right again; a batch that
 * fails otherwise reruns each break alone, whose verify must fail on its case. Then it runs the
 * type's scenarios. `vm.only` makes it quick: only those cases' breaks run, and no scenario. A
 * failed apply or verify ends the run; a failed repair ends the breaks. The VM is removed once every step passed, and kept for a look otherwise.
 */
export async function testNodeType(
  tools: PuniInfraTestTools,
  type: PuniNodeType,
  vm: {
    readonly name: string;
    readonly port: number;
    readonly ansible: string;
    readonly keep: boolean;
    /** A quick test's breaks, by case id: only these run, and no scenario. */
    readonly only?: ReadonlySet<string> | undefined;
  },
): Promise<PuniInfraTestRun> {
  const steps: PuniInfraTestStep[] = [];
  const add = (step: string, verdict: 'passed' | 'failed', detail?: string) => {
    steps.push({ step, verdict, ...(detail === undefined ? {} : { detail }) });
    tools.progress(
      `${verdict === 'passed' ? 'ok  ' : 'FAIL'} ${step}${detail === undefined ? '' : `: ${detail}`}`,
    );
  };
  /** Records a step as passed when `held`, and says whether it was. */
  const record = (step: string, held: boolean, detail?: string) => {
    add(step, held ? 'passed' : 'failed', detail);
    return held;
  };
  const fail = (step: string, detail: string) => {
    add(step, 'failed', detail);
  };
  const { name } = vm;
  const file = tools.caseFile(type);
  const ended = (): PuniInfraTestRun => {
    const passed = steps.every((step) => step.verdict !== 'failed');
    const kept = vm.keep || !passed;
    if (!kept) tools.testVms.down(name);
    tools.progress(`${type}: ${passed ? 'passed' : 'failed'}${kept ? `; ${name} is kept` : ''}`);
    return { type, vm: name, passed, steps, kept };
  };
  const unbroken = file.cases.filter((one) => one.break === undefined && one.noBreak === undefined);
  if (unbroken.length > 0) {
    fail(
      'every case has a break or says why it has none',
      unbroken.map((one) => `${one.id} has neither break nor no_break`).join('; '),
    );
    tools.progress(`${type}: failed before its test VM started`);
    return { type, vm: name, passed: false, steps, kept: false };
  }
  if (tools.testVms.names().includes(name)) tools.testVms.down(name);
  tools.progress(`${type}: starting the test VM ${name}`);
  tools.testVms.up(vm.ansible, name, vm.port);
  if (file.prepare !== undefined) {
    const prepared = await tools.testVms.runAsRoot(name, tools.readAnsibleFile(file.prepare));
    const ok = prepared.exitCode === 0;
    if (!record(`prepare ${file.prepare}`, ok, ok ? undefined : ranWhy(prepared))) return ended();
  }
  const { path: varsPath, vars } = tools.writeVars(type, name, tools.testVms.fixtures(name));
  const applied = async (step: string) => {
    const done = await tools.apply(name, varsPath);
    return { done, ok: record(step, done.failed === undefined, done.failed) };
  };
  const first = await applied('apply');
  if (!first.ok) return ended();
  const second = await tools.apply(name, varsPath);
  const { drift, upkeep } = driftOf(second.changed);
  if (
    !record(
      'a second apply changes nothing',
      second.failed === undefined && drift.length === 0,
      second.failed ??
        (drift.length > 0
          ? `it changed ${drift.join('; ')}`
          : upkeep.length > 0
            ? `upkeep only: ${upkeep.join('; ')}`
            : undefined),
    )
  ) {
    return ended();
  }
  const verified = await tools.verify(name, varsPath);
  if (
    !record(
      'verify: just right',
      verified.justRight,
      verified.justRight ? undefined : notJustRight(verified),
    )
  ) {
    return ended();
  }
  /** Runs one break alone; false once its repair failed, which ends the breaks. */
  const alone = async (one: PuniVerifyCase & { readonly break: string }, note?: string) => {
    const noted = (detail: string | undefined) =>
      note === undefined ? detail : detail === undefined ? note : `${note}; ${detail}`;
    const broken = await tools.testVms.runAsRoot(name, one.break);
    if (broken.exitCode === 0) {
      const after = await tools.verify(name, varsPath);
      const failed = failedCasesOf(after);
      record(
        `break ${one.id}: verify fails on it`,
        // A verify play that did not run fails every case, and proves none of them can fail.
        after.failed === undefined && failed.includes(one.id),
        noted(
          after.failed !== undefined
            ? `the verify play failed: ${after.failed}`
            : after.justRight
              ? 'verify still says just right'
              : failed.includes(one.id)
                ? `fails ${failed.join(', ')}`
                : `${one.id} still passes; ${notJustRight(after)}`,
        ),
      );
    } else {
      fail(
        `break ${one.id}: verify fails on it`,
        noted(`the break did not run: ${ranWhy(broken)}`) ?? '',
      );
    }
    const repair = await tools.apply(name, varsPath);
    const again = repair.failed === undefined ? await tools.verify(name, varsPath) : undefined;
    return record(
      `break ${one.id}: an apply repairs it`,
      again?.justRight === true,
      repair.failed ?? (again === undefined || again.justRight ? undefined : notJustRight(again)),
    );
  };
  /**
   * Runs a batch's breaks together: one verify must fail on exactly the batch's cases and one
   * apply repair them all. Otherwise, once the apply has repaired the VM, each break runs alone.
   * False once a repair failed, which ends the breaks.
   */
  const together = async (batch: readonly (PuniVerifyCase & { readonly break: string })[]) => {
    const ids = batch.map((one) => one.id);
    tools.progress(`batch ${ids.join(', ')}`);
    let why: string | undefined;
    for (const one of batch) {
      const broken = await tools.testVms.runAsRoot(name, one.break);
      if (broken.exitCode !== 0) {
        why = `the break of ${one.id} did not run: ${ranWhy(broken)}`;
        break;
      }
    }
    const after = why === undefined ? await tools.verify(name, varsPath) : undefined;
    const failed = after === undefined ? [] : failedCasesOf(after);
    if (after !== undefined) {
      const missed = ids.filter((id) => !failed.includes(id));
      const more = failed.filter((id) => !ids.includes(id));
      const lists = after.inventory.filter((one) => !one.passed).map((one) => one.list);
      // Only the cases may fail: a failed list or preview could hide what else a break did.
      why =
        after.failed !== undefined
          ? `the verify play failed: ${after.failed}`
          : after.preview.failed !== undefined
            ? 'the preview failed'
            : lists.length > 0
              ? `inventory ${lists.join(', ')} failed too`
              : missed.length > 0
                ? `${missed.join(', ')} still passed`
                : more.length > 0
                  ? `${more.join(', ')} failed too`
                  : undefined;
    }
    const repair = await tools.apply(name, varsPath);
    const again = repair.failed === undefined ? await tools.verify(name, varsPath) : undefined;
    const repaired = again?.justRight === true;
    const others = (one: PuniVerifyCase) => ids.filter((id) => id !== one.id).join(', ');
    if (why === undefined) {
      for (const one of batch) {
        add(
          `break ${one.id}: verify fails on it`,
          'passed',
          `in a batch with ${others(one)}; verify failed on exactly them`,
        );
        record(
          `break ${one.id}: an apply repairs it`,
          repaired,
          repaired
            ? `one apply repaired the batch`
            : (repair.failed ?? (again === undefined ? undefined : notJustRight(again))),
        );
      }
      return repaired;
    }
    tools.progress(`batch ${ids.join(', ')} falls back to one break at a time: ${why}`);
    if (!repaired) {
      fail(
        `batch ${ids.join(', ')}: an apply repairs it`,
        `${why}; ${repair.failed ?? (again === undefined ? '' : notJustRight(again))}`,
      );
      return false;
    }
    for (const one of batch) {
      if (!(await alone(one, `alone, after its batch fell back (${why})`))) return false;
    }
    return true;
  };
  const breakable = file.cases.filter(
    (one): one is PuniVerifyCase & { readonly break: string } =>
      one.break !== undefined && (vm.only === undefined || vm.only.has(one.id)),
  );
  for (const batch of breakBatches(breakable, file.roles)) {
    const [first] = batch;
    if (first === undefined) continue;
    const held = batch.length === 1 ? await alone(first) : await together(batch);
    if (!held) return ended();
  }
  for (const scenario of file.scenarios) {
    const step = `scenario ${scenario.path}`;
    if (vm.only !== undefined) {
      steps.push({ step, verdict: 'not run', detail: 'a quick test runs no scenario' });
      continue;
    }
    if (scenario.args === undefined) {
      steps.push({
        step,
        verdict: 'not run',
        detail: scenario.manual ?? 'it says not how to run it',
      });
      tools.progress(`note ${step} not run: ${scenario.manual ?? ''}`);
      continue;
    }
    const args = scenarioArguments(scenario.args, {
      ...{ vm: name, firstChangeId: first.done.changeId, image: first.done.image, vars },
    });
    if ('problem' in args) {
      fail(step, args.problem);
      continue;
    }
    const ran = await tools.runScript(scenario.path, args, scenario.path.replaceAll('/', '-'));
    record(
      step,
      ran.exitCode === 0,
      ran.exitCode === 0
        ? undefined
        : `exit ${String(ran.exitCode)}: ${ran.lastLine}; see ${ran.log}`,
    );
  }
  return ended();
}
