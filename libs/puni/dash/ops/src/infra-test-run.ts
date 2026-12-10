import type { PuniOpsProbed, PuniOpsVerifyOutcome, PuniTestVmsResource } from './contract';
import type { PuniInfraTestStep } from './infra-tests';
import type { PuniNodeType } from './nodes';
import { scenarioArguments } from './infra-test-scenarios';
import { driftOf } from './verify-upkeep';
import { breakBatches, rolesOfCases, targetsMeetOf } from './infra-test-breaks';
import {
  afterBreaksApply,
  afterBreaksVerify,
  firstApply,
  firstVerify,
  secondApply,
} from './infra-tests';
import type { PuniCaseFile, PuniVerifyCase } from './verify-cases';

/** A live apply of a test VM through guard, as `puni dash ops vm test` makes it. */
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

/** What `puni dash ops vm test` needs of the rest of puni to test one type on one test VM. */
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
  /** A live apply through guard: of every role, or only of `roles` (guard and base run in any). */
  readonly apply: (
    name: string,
    varsPath: string,
    roles?: readonly string[],
  ) => Promise<PuniTestApplied>;
  readonly verify: (name: string, varsPath: string) => Promise<PuniOpsVerifyOutcome>;
  /** A verify of the probes and lists alone, without the preview: how a break is judged. */
  readonly probe: (name: string, varsPath: string) => Promise<PuniOpsProbed>;
  /** Runs a script of `infra/ansible`, by its path there, on this machine. */
  readonly runScript: (
    path: string,
    args: readonly string[],
    what: string,
  ) => Promise<PuniScriptRun>;
  readonly progress: (line: string) => void;
  readonly pause: (seconds: number) => Promise<void>;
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

const failedCasesOf = (outcome: PuniOpsProbed) =>
  outcome.cases.filter((one) => !one.passed).map((one) => one.id);

const probesOnly = 'verify (probes only)';

const probesPass = (outcome: PuniOpsProbed) =>
  outcome.failed === undefined &&
  outcome.cases.every((one) => one.passed) &&
  outcome.inventory.every((one) => one.passed);

function probesWrong(outcome: PuniOpsProbed): string[] {
  const lists = outcome.inventory.filter((one) => !one.passed).map((one) => one.list);
  return [
    ...failedCasesOf(outcome).map((id) => `${id} fails`),
    ...lists.map((list) => `inventory ${list} fails`),
    ...(outcome.failed === undefined ? [] : [outcome.failed]),
  ];
}

/** Why a verify that should pass did not: its preview, failed cases, lists and play. */
function notJustRight(outcome: PuniOpsVerifyOutcome): string {
  return [
    ...(outcome.preview.failed === undefined ? [] : [`the preview failed`]),
    ...(outcome.preview.changed.length === 0
      ? []
      : [`the preview would change ${outcome.preview.changed.join('; ')}`]),
    ...probesWrong(outcome),
  ].join(', ');
}

// How long a batch's breaks and repair may take before the VM puts SSH back itself.
export const reachDelay = 900;

const reachDirectory = '/var/lib/puni-test';

/** Keeps SSH's settings and root's keys, and arms a VM timer that puts them back unless stopped. */
export const keepReach = [
  `set -e; install -d -m 0700 ${reachDirectory}`,
  `tar -C / -cpf ${reachDirectory}/reach.tar etc/ssh root/.ssh`,
  `systemd-run --quiet --unit=puni-test-reach --on-active=${String(reachDelay)} /bin/sh -c 'rm -rf /etc/ssh /root/.ssh && tar -C / -xpf ${reachDirectory}/reach.tar && systemctl try-restart ssh.service'`,
].join('; ');

export const dropReach = `systemctl stop puni-test-reach.timer 2>/dev/null; systemctl reset-failed puni-test-reach.service 2>/dev/null; rm -rf ${reachDirectory} && test ! -e ${reachDirectory}`;

/**
 * Tests one node type on a fresh test VM `name`: prepares it, applies its playbook through guard,
 * applies again (nothing may change but upkeep), verifies it just right, runs the breaks in
 * {@link breakBatches}' batches (probes judge, their roles' apply repairs), applies and verifies in
 * full again, then runs the scenarios; `vm.only` makes it quick. A failed apply or verify ends the
 * run, a failed repair the breaks. A VM that passed is removed, others kept.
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
    const prepared = file.prepare.endsWith('.ts')
      ? await tools.runScript(file.prepare, [name], 'prepare')
      : await tools.testVms.runAsRoot(name, tools.readAnsibleFile(file.prepare));
    const ok = prepared.exitCode === 0;
    if (
      !record(
        `prepare ${file.prepare}`,
        ok,
        ok
          ? undefined
          : ranWhy({
              exitCode: prepared.exitCode,
              lastError:
                'lastError' in prepared
                  ? prepared.lastError
                  : prepared.lastLine || `see ${prepared.log}`,
            }),
      )
    )
      return ended();
  }
  const { path: varsPath, vars } = tools.writeVars(type, name, tools.testVms.fixtures(name));
  const applied = async (step: string) => {
    const done = await tools.apply(name, varsPath);
    return { done, ok: record(step, done.failed === undefined, done.failed) };
  };
  const first = await applied(firstApply);
  if (!first.ok) return ended();
  const second = await tools.apply(name, varsPath);
  const { drift, upkeep } = driftOf(second.changed);
  if (
    !record(
      secondApply,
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
      firstVerify,
      verified.justRight,
      verified.justRight ? undefined : notJustRight(verified),
    )
  ) {
    return ended();
  }
  /** An apply of `roles` (every role when undefined), then probes: whether it repaired the VM. */
  const repair = async (roles: readonly string[] | undefined) => {
    const applied = await tools.apply(name, varsPath, roles);
    const again = applied.failed === undefined ? await tools.probe(name, varsPath) : undefined;
    const ok = again !== undefined && probesPass(again);
    return {
      ok,
      why: ok
        ? undefined
        : (applied.failed ?? (again === undefined ? '' : probesWrong(again).join(', '))),
    };
  };
  const applying = (roles: readonly string[]) => `applied ${roles.join(', ')}`;
  /** Runs one break alone; false once its repair failed, which ends the breaks. */
  const alone = async (one: PuniVerifyCase & { readonly break: string }, note?: string) => {
    const noted = (detail: string | undefined) =>
      note === undefined ? detail : detail === undefined ? note : `${note}; ${detail}`;
    const broken = await tools.testVms.runAsRoot(name, one.break);
    if (broken.exitCode === 0) {
      const after = await tools.probe(name, varsPath);
      const failed = failedCasesOf(after);
      record(
        `break ${one.id}: ${probesOnly} fails on it`,
        // A verify play that did not run fails every case, and proves none of them can fail.
        after.failed === undefined && failed.includes(one.id),
        noted(
          after.failed !== undefined
            ? `the verify play failed: ${after.failed}`
            : probesPass(after)
              ? 'every case and list still passes'
              : failed.includes(one.id)
                ? `fails ${failed.join(', ')}`
                : `${one.id} still passes; ${probesWrong(after).join(', ')}`,
        ),
      );
    } else {
      fail(
        `break ${one.id}: ${probesOnly} fails on it`,
        noted(`the break did not run: ${ranWhy(broken)}`) ?? '',
      );
    }
    const roles = rolesOfCases([one], file.roles);
    const done = await repair(roles);
    return record(
      `break ${one.id}: an apply of its roles repairs it, by ${probesOnly}`,
      done.ok,
      done.why === undefined ? applying(roles) : `${applying(roles)}; ${done.why}`,
    );
  };
  // Whether root's SSH reaches the VM; once a batch cut it, after the VM's timer put it back.
  const reachedAfterTimer = async (ids: string) => {
    if ((await tools.testVms.runAsRoot(name, 'true')).exitCode === 0) return 'reached';
    tools.progress(`batch ${ids}: SSH is cut; the VM puts it back within ${String(reachDelay)} s`);
    await tools.pause(reachDelay);
    for (let tries = 0; tries < 10; tries += 1) {
      if ((await tools.testVms.runAsRoot(name, 'true')).exitCode === 0) return 'put back';
      await tools.pause(30);
    }
    return 'cut';
  };
  /** Probes fail on the batch (and what its targets name), its roles repair it; else one at a time. */
  const together = async (batch: readonly (PuniVerifyCase & { readonly break: string })[]) => {
    const ids = batch.map((one) => one.id);
    const named = ids.join(', ');
    const roles = rolesOfCases(batch, file.roles);
    tools.progress(`batch ${named}`);
    const kept = await tools.testVms.runAsRoot(name, keepReach);
    if (kept.exitCode !== 0) {
      tools.progress(`batch ${named} runs one break at a time: SSH could not be kept first`);
      for (const one of batch) {
        const note = `alone, as SSH could not be kept for its batch (${ranWhy(kept)})`;
        if (!(await alone(one, note))) return false;
      }
      return true;
    }
    let why: string | undefined;
    for (const one of batch) {
      const broken = await tools.testVms.runAsRoot(name, one.break);
      if (broken.exitCode !== 0) {
        why = `the break of ${one.id} did not run: ${ranWhy(broken)}`;
        break;
      }
    }
    const after = why === undefined ? await tools.probe(name, varsPath) : undefined;
    const failed = after === undefined ? [] : failedCasesOf(after);
    const explained: string[] = [];
    if (after !== undefined) {
      const missed = ids.filter((id) => !failed.includes(id));
      const more = failed.filter((id) => !ids.includes(id));
      // A case outside the batch may fail too when a mate's break names what it probes.
      const byMate = (id: string) => {
        const other = file.cases.find((one) => one.id === id);
        return other !== undefined && batch.some((one) => targetsMeetOf(one, other));
      };
      explained.push(...more.filter(byMate));
      const unexplained = more.filter((id) => !byMate(id));
      const lists = after.inventory.filter((one) => !one.passed).map((one) => one.list);
      // A failed list could hide what else a break did.
      why =
        after.failed !== undefined
          ? `the verify play failed: ${after.failed}`
          : lists.length > 0
            ? `inventory ${lists.join(', ')} failed too`
            : missed.length > 0
              ? `${missed.join(', ')} still passed`
              : unexplained.length > 0
                ? `${unexplained.join(', ')} failed too`
                : undefined;
    }
    let done = await repair(roles);
    let how = applying(roles);
    if (!done.ok && why !== undefined) {
      const reach = await reachedAfterTimer(named);
      if (reach === 'put back') {
        done = await repair(undefined);
        how = `${how}, which did not reach the VM (${done.why ?? ''}); once its timer put SSH back, every role applied`;
      } else if (reach === 'cut') {
        how = `${how}; SSH stayed cut after the VM's timer`;
      }
    }
    if (done.ok) {
      const dropped = await tools.testVms.runAsRoot(name, dropReach);
      if (dropped.exitCode !== 0) {
        fail(`batch ${named}: the copy of SSH it kept is removed`, ranWhy(dropped));
        return false;
      }
    }
    const others = (one: PuniVerifyCase) => ids.filter((id) => id !== one.id).join(', ');
    const also = explained.length === 0 ? '' : `, and on ${explained.join(', ')}, which they name`;
    if (why === undefined) {
      for (const one of batch) {
        add(
          `break ${one.id}: ${probesOnly} fails on it`,
          'passed',
          `in a batch with ${others(one)}; verify failed on them${also}`,
        );
        record(
          `break ${one.id}: an apply of its roles repairs it, by ${probesOnly}`,
          done.ok,
          done.ok ? `${how} once for the batch` : `${how}; ${done.why ?? ''}`,
        );
      }
      return done.ok;
    }
    tools.progress(`batch ${named} falls back to one break at a time: ${why}`);
    if (!done.ok) {
      fail(
        `batch ${named}: an apply of its roles repairs it, by ${probesOnly}`,
        `${why}; ${how}; ${done.why ?? ''}`,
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
  for (const batch of breakBatches(breakable)) {
    const [first] = batch;
    if (first === undefined) continue;
    const held = batch.length === 1 ? await alone(first) : await together(batch);
    if (!held) return ended();
  }
  const finalSteps = [afterBreaksApply, afterBreaksVerify] as const;
  if (breakable.length === 0 && vm.only !== undefined) {
    for (const step of finalSteps) steps.push({ step, verdict: 'not run', detail: 'no break ran' });
  } else {
    const last = await tools.apply(name, varsPath);
    const after = driftOf(last.changed);
    if (
      !record(
        afterBreaksApply,
        last.failed === undefined && after.drift.length === 0,
        last.failed ??
          (after.drift.length > 0
            ? `it changed ${after.drift.join('; ')}`
            : after.upkeep.length > 0
              ? `upkeep only: ${after.upkeep.join('; ')}`
              : undefined),
      )
    ) {
      return ended();
    }
    const final = await tools.verify(name, varsPath);
    if (
      !record(afterBreaksVerify, final.justRight, final.justRight ? undefined : notJustRight(final))
    ) {
      return ended();
    }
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
