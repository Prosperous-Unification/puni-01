import { join } from 'node:path';
import { describeValue, isRecord } from '@puni-monorepo/shared-checkout';
import { describeCause } from '@puni-monorepo/shared-failures';
import { nodeTypes, type PuniNodeType } from './nodes';

/** What became of a step: a scenario a person runs by hand is `not run`, which fails nothing. */
const infraTestVerdicts = ['passed', 'failed', 'not run'] as const;

type PuniInfraTestVerdict = (typeof infraTestVerdicts)[number];

/** One step of `puni dash ops test` on a type's test VM, and what became of it. */
export interface PuniInfraTestStep {
  readonly step: string;
  readonly verdict: PuniInfraTestVerdict;
  /** Why it failed or was not run, or what it noted (upkeep). */
  readonly detail?: string | undefined;
}

/**
 * How much a test broke: `full` every case with a break, and its scenarios; `quick` only the cases
 * of the roles changed since the last passing full test, and no scenario. Only a full test lets
 * a real node through.
 */
const infraTestScopes = ['full', 'quick'] as const;

export type PuniInfraTestScope = (typeof infraTestScopes)[number];

/**
 * What `puni dash ops test TYPE` proved, at one tree of `infra/ansible`: written to
 * {@link infraTestStampPath} whether it passed or not. Converge reads the full test's file alone
 * before a real apply; a quick test writes its own file, so it never replaces a full test's.
 */
export interface PuniInfraTestStamp {
  readonly type: PuniNodeType;
  readonly scope: PuniInfraTestScope;
  /** A quick test's: the commit of the passing full test it compared against. */
  readonly base?: string | undefined;
  /** `git rev-parse COMMIT:infra/ansible`: the tree the test ran, committed and clean. */
  readonly tree: string;
  readonly commit: string;
  readonly at: string;
  readonly passed: boolean;
  readonly steps: readonly PuniInfraTestStep[];
}

/** The stamps' directory in puni's cache: one file per type. */
export function infraTestsDirectory(cache: string): string {
  return join(cache, 'infra-tests');
}

/**
 * The commit a quick test of a type compares against: the commit of its full test's stamp, when
 * that test passed as a real apply needs ({@link fullStampProblem}); or the problem.
 */
export function quickBase(
  type: string,
  path: string,
  stampText: string | undefined,
): { readonly commit: string } | { readonly problem: string } {
  const lead = `a quick test of ${type} compares against its last passing full test, and`;
  const full = `run ${infraTestCommand(type)} without --quick first`;
  if (stampText === undefined) return { problem: `${lead} ${path} does not exist; ${full}` };
  const read = readInfraTestStamp(stampText);
  if ('problem' in read) return { problem: `${lead} ${path} ${read.problem}; ${full}` };
  const problem = fullStampProblem(read.stamp, type);
  if (problem !== undefined) return { problem: `${lead} ${path} ${problem}; ${full}` };
  return { commit: read.stamp.commit };
}

/** Where a type's stamp is: `TYPE.json` for a full test, `TYPE.quick.json` for a quick one. */
export function infraTestStampPath(
  cache: string,
  type: string,
  scope: PuniInfraTestScope = 'full',
): string {
  return join(infraTestsDirectory(cache), scope === 'full' ? `${type}.json` : `${type}.quick.json`);
}

/** The command that writes a type's stamp, as a refusal names it. */
function infraTestCommand(type: string): string {
  return `puni dash ops test ${type}`;
}

/** The steps every test of a type takes, which a stamp lets a real node through only once passed. */
export const everyTestPasses = ['apply', 'a second apply changes nothing', 'verify: just right'];

/** A stamp file's text read, or the problem with it. */
function readInfraTestStamp(
  text: string,
): { readonly stamp: PuniInfraTestStamp } | { readonly problem: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (cause) {
    return { problem: `is not JSON (${describeCause(cause)})` };
  }
  if (!isRecord(parsed)) return { problem: `holds ${describeValue(parsed)}, not an object` };
  const { type, scope, base, tree, commit, at, passed, steps } = parsed;
  if (!nodeTypes.some((known) => known === type)) {
    return { problem: `names the type ${describeValue(type)}, none of ${nodeTypes.join(', ')}` };
  }
  const named = nodeTypes.find((known) => known === type);
  if (named === undefined) return { problem: `names no type` };
  if (typeof tree !== 'string' || typeof commit !== 'string' || typeof at !== 'string') {
    return { problem: 'holds no tree, commit and time as text' };
  }
  if (typeof passed !== 'boolean') return { problem: 'says neither passed: true nor false' };
  const scoped = infraTestScopes.find((known) => known === scope);
  if (scoped === undefined) return { problem: 'says neither scope: full nor quick' };
  if (base !== undefined && typeof base !== 'string') return { problem: 'holds a base not text' };
  if (!Array.isArray(steps)) return { problem: 'holds no list of steps' };
  const read = steps.map((step: unknown): PuniInfraTestStep => {
    const verdict = isRecord(step)
      ? infraTestVerdicts.find((known) => known === step['verdict'])
      : undefined;
    return {
      step: isRecord(step) && typeof step['step'] === 'string' ? step['step'] : '(unnamed)',
      // A step that says no verdict puni writes counts as failed.
      verdict: verdict ?? 'failed',
    };
  });
  return {
    stamp: {
      ...{ type: named, scope: scoped, tree, commit, at, passed, steps: read },
      ...(base === undefined ? {} : { base }),
    },
  };
}

/**
 * Why a live apply of a real node is refused for want of a passing full `puni dash ops test` of
 * its type at the tree it would apply, or undefined when one stands. A quick test's stamp never
 * stands; a refusal names one at the tree (`quickText`). A test machine needs no stamp:
 * the test itself applies to them. `stampText` is the stamp file's text, undefined when absent.
 * The stamp lies in the caller's own cache, so this catches mistakes only, as the release does;
 * what holds a real apply is the person who approves its preview by its digest.
 */
export function stampRefusal(gate: {
  readonly node: { readonly name: string; readonly type: string; readonly isTestMachine: boolean };
  readonly tree: string;
  readonly path: string;
  readonly stampText: string | undefined;
  /** The type's quick stamp's text, undefined when absent: a refusal names one at this tree. */
  readonly quickText?: string | undefined;
}): string | undefined {
  const { node, tree, path, stampText } = gate;
  if (node.isTestMachine) return undefined;
  const quick = gate.quickText === undefined ? undefined : readInfraTestStamp(gate.quickText);
  const quickHere =
    quick !== undefined && 'stamp' in quick && quick.stamp.tree === tree
      ? `; a quick test (--quick) of ${node.type} ran at this tree, and a quick test never lets a real node through`
      : '';
  const run = `run ${infraTestCommand(node.type)} at this commit first, without --quick`;
  const prefix = `${node.name} is a real node, applied only once a full test of its type has passed at the infra/ansible it would apply (tree ${tree.slice(0, 12)})`;
  const refused = (why: string) => `${prefix}, and ${why}${quickHere}; ${run}`;
  if (stampText === undefined) return refused(`${path} does not exist`);
  const read = readInfraTestStamp(stampText);
  if ('problem' in read) return refused(`${path} ${read.problem}`);
  const { stamp } = read;
  const problem = fullStampProblem(stamp, node.type);
  if (problem !== undefined) return refused(`${path} ${problem}`);
  if (stamp.tree !== tree) {
    return refused(
      `the last full test of ${node.type} ran at another tree (${stamp.tree.slice(0, 12)}, commit ${stamp.commit.slice(0, 12)})`,
    );
  }
  return undefined;
}

/**
 * Why a stamp is no passing full test of `type`, whatever its tree, or undefined when it is one:
 * of the type, full, passed, with no failed step and every step of {@link everyTestPasses}.
 */
function fullStampProblem(stamp: PuniInfraTestStamp, type: string): string | undefined {
  if (stamp.type !== type) return `is the stamp of ${stamp.type}, not ${type}`;
  if (stamp.scope !== 'full') {
    return `is a quick test's (--quick: it broke only the cases of the roles changed since ${stamp.base?.slice(0, 12) ?? 'its base'}, and ran no scenario), which never lets a real node through`;
  }
  const failed = stamp.steps.filter((step) => step.verdict === 'failed').map((step) => step.step);
  if (!stamp.passed || failed.length > 0) {
    return `says the test of ${type} failed (${failed.join('; ') || 'no step named'})`;
  }
  const missing = everyTestPasses.filter(
    (step) => !stamp.steps.some((one) => one.step === step && one.verdict === 'passed'),
  );
  if (missing.length > 0) return `says the test of ${type} did not pass ${missing.join(', ')}`;
  return undefined;
}
