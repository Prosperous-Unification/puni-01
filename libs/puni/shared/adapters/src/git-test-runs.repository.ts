import { type } from 'arktype';
import { corj, settled } from '@puni-monorepo/shared-failures';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, posix } from 'node:path';
import * as ports from '@puni-monorepo/shared-ports';
import { checkedEnvironment } from './agent-processes.repository';
import { gitTimeLimit, runGitAwaited } from './bun-git-run.repository';
import { createBunProcessRunner, type PuniProcessExit } from './bun-process-runner.repository';
import { gitText as worktreeText } from './run-sandboxes.repository';
import { ambientEnvironment, commandTimeLimit, runCommand } from './leaf-commands.repository';
import { treeDifferencesOf } from './git-tree-differences.repository';
import { createWorkingTreeDigest } from './working-tree-digest.repository';
import { prepareDependencies } from './worktree-dependencies.repository';

type PuniSerialiser = <Value>(step: () => Promise<Value>) => Promise<Value>;

/** Selector proofs use {@link runCommand} with a per-run limit in milliseconds, defaulting to {@link commandTimeLimit}. */
export interface PuniGitTestRunOptions {
  readonly timeLimit?: number;
  /** Queues worktree adds; a caller that fetches passes its queue, as a fetch reads every HEAD. */
  readonly inTurn?: PuniSerialiser;
  readonly runCommand?: typeof runCommand;
  readonly workingTreeDigest?: ports.PuniWorkingTreeDigest;
}

export async function runSelectorProof(
  runs: Pick<ports.PuniTestRuns, 'run'>,
  source: ports.PuniTestSource,
  files: ports.PuniTestRequest['files'],
  test: string | ports.PuniTestReference,
  side: 'with' | 'without',
): Promise<ports.PuniTestRun> {
  const reference = ports.testReferenceOf(typeof test === 'string' ? { name: test } : test);
  if ('problem' in reference) return brokenBecause(reference.problem);
  const selector = ports.testSelectorOf(reference);
  if ('problem' in selector) return brokenBecause(selector.problem);
  const { expect, expectedCase } = reference;
  const outcome = await runs.run({
    source,
    selector,
    files,
    ...(expect === undefined ? {} : { expect }),
    ...(expectedCase === undefined ? {} : { expectedCase }),
  });
  if (outcome.kind !== 'failed') return outcome;
  if (side === 'with') return { kind: 'failed' };
  if (reference.expect !== undefined) {
    return outcome.cases.some(({ named, matched }) => named && matched)
      ? { kind: 'failed' }
      : { kind: 'broken', why: 'the named case did not fail with the declared diagnostic' };
  }
  const failedItself = selector.kind === 'file' || outcome.cases.some(({ named }) => named);
  return failedItself ? { kind: 'failed' } : { kind: 'passed' };
}

export type PuniGateContext =
  | {
      stage: 'candidate';
      selectors: readonly ports.PuniTestReference[];
      acceptsTaskProof: (row: unknown, run: unknown, graph: unknown) => boolean;
    }
  | { stage: 'moved-base'; candidateBase: string; candidateHead: string };

const jsonValue = type('string.json.parse');
const proofRow = jsonValue.to({ proofKey: /^[a-f0-9]{64}$/u });
const optionalJson = (path: string) =>
  fs.existsSync(path) ? jsonValue(fs.readFileSync(path, 'utf8')) : undefined;

/** Copy only verified task results from a successful gate into a new disposable worktree. */
export function createTaskProofCache() {
  const verified = new Map<string, string>();
  return (
    directory: string,
    log: string,
    attempt: string | undefined,
    inputs: readonly unknown[],
    context?: PuniGateContext,
  ) => {
    if (!attempt || context?.stage !== 'candidate' || !Bun.which('node')) return undefined;
    const manifest = join(directory, 'node_modules/nx/package.json');
    if (!fs.existsSync(manifest) || !fs.existsSync(join(directory, 'bun.lock'))) return undefined;
    const nx = Bun.SHA256.hash(fs.readFileSync(manifest), 'hex');
    const runtime = Bun.spawnSync(['node', '--version'], { cwd: directory });
    if (runtime.exitCode !== 0) return undefined;
    const versions = [Bun.revision, nx, runtime.stdout.toString()];
    const key = JSON.stringify([attempt, inputs, context.selectors, versions]);
    const local = join(directory, '.nx', 'delivery');
    const saved = verified.get(key);
    if (saved && fs.existsSync(saved)) fs.cpSync(saved, local, { recursive: true });
    return {
      save() {
        const receipt = join(attempt, 'delivery-task-cache', basename(log));
        for (const line of fs.readFileSync(log, 'utf8').trim().split('\n')) {
          const row = proofRow(line);
          if (row instanceof type.errors) continue;
          const { proofKey } = row;
          const cache = join(local, proofKey);
          const run = optionalJson(join(cache, 'cache', 'run.json'));
          const graph = optionalJson(join(cache, 'data', 'project-graph.json'));
          if (context.acceptsTaskProof(row, run, graph))
            fs.cpSync(cache, join(receipt, proofKey), { recursive: true });
        }
        if (fs.existsSync(receipt)) verified.set(key, receipt);
      },
    };
  };
}

type PuniCommandRun = Awaited<ReturnType<typeof runCommand>>;

const git = (directory: string, args: readonly string[]): Promise<PuniProcessExit> =>
  runGitAwaited(directory, args, { GIT_ASKPASS: 'true' });

const gitText = (directory: string, args: readonly string[]) =>
  worktreeText(directory, args, gitTimeLimit);

const literalPattern = (title: string): string => title.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

function testCommand(selector: ports.PuniTestSelector, report: string): readonly string[] {
  return [
    'bun',
    'test',
    `./${selector.file}`,
    ...(selector.kind === 'case' ? ['-t', literalPattern(selector.title)] : []),
    '--reporter=junit',
    `--reporter-outfile=${report}`,
  ];
}

const namedEntities: Readonly<Record<string, string>> = {
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  amp: '&',
};

// In one pass, so that a decoded `&amp;` never starts another reference.
function xmlText(value: string): string {
  return value.replaceAll(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/giu, (whole, name: string) => {
    if (!name.startsWith('#')) return namedEntities[name] ?? whole;
    const hex = name[1] === 'x' || name[1] === 'X';
    const point = Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
    return point <= 0x10ffff ? String.fromCodePoint(point) : whole;
  });
}

interface PuniReportedCase {
  readonly name: string;
  readonly skipped: boolean;
  readonly failure: string | undefined;
}

function reportedCases(xml: string): readonly PuniReportedCase[] {
  return [...xml.matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/gu)].map(
    ([, attributes = '', body = '']) => {
      const message = /<failure\b[^>]*?message="([^"]*)"/u.exec(body)?.[1];
      return {
        name: xmlText(/\bname="([^"]*)"/u.exec(attributes)?.[1] ?? ''),
        skipped: /<skipped\b/u.test(body),
        failure:
          message === undefined ? (/<failure\b/u.test(body) ? '' : undefined) : xmlText(message),
      };
    },
  );
}

type PuniBrokenTestRun = Extract<ports.PuniTestOutcome, { readonly kind: 'broken' }>;

const brokenBecause = (why: string): PuniBrokenTestRun => ({
  kind: 'broken',
  why: corj.scrubText(why),
});

interface PuniCaseRequest {
  readonly title: string | undefined;
  readonly expect: string | undefined;
}

function failedCaseOf(
  { name, failure }: PuniReportedCase,
  { title, expect }: PuniCaseRequest,
): ports.PuniFailedTestCase {
  const diagnostic = failure ?? '';
  const message = corj.scrubText(diagnostic);
  const returned = {
    name: corj.scrubText(name),
    message,
    ...(name === title ? { named: true as const } : {}),
  };
  if (expect === undefined) return returned;
  return {
    ...returned,
    matched: name === title && diagnostic.includes(expect) && message.includes(expect),
  };
}

function failingCasesOf(
  failed: readonly PuniReportedCase[],
  request: PuniCaseRequest,
): ports.PuniTestOutcome | undefined {
  const returned = failed.map((reported) => failedCaseOf(reported, request));
  const [first, ...rest] = [
    ...returned.filter(({ named }) => named === true),
    ...returned.filter(({ named }) => named !== true),
  ];
  return first === undefined ? undefined : { kind: 'failed', cases: [first, ...rest] };
}

function testOutcomeOf(
  selector: ports.PuniTestSelector,
  { title, expect }: PuniCaseRequest,
  xml: string | undefined,
  run: PuniCommandRun,
): ports.PuniTestOutcome {
  if (xml === undefined) return brokenBecause(`it wrote no test report: ${run.output}`);
  const cases = reportedCases(xml);
  const unhandled = cases.find(({ name }) => name === '(unhandled error)');
  if (unhandled !== undefined) {
    return brokenBecause(unhandled.failure ?? 'an error outside every test');
  }
  const failed = cases.filter(({ skipped, failure }) => !skipped && failure !== undefined);
  const unexplained = brokenBecause(`no case failed, yet the run did: ${run.output}`);
  if (title === undefined) {
    if (cases.every(({ skipped }) => skipped)) {
      return brokenBecause(`no case in ${selector.file} ran`);
    }
  } else {
    const { file } = selector;
    const named = cases.filter(({ name }) => name === title);
    if (named.length === 0) return brokenBecause(`no case named "${title}" is in ${file}`);
    if (named.length > 1) {
      return brokenBecause(
        `${String(named.length)} cases in ${file} carry the title "${title}", so it names no single case`,
      );
    }
    if (named.every(({ skipped }) => skipped)) {
      return brokenBecause(`the case "${title}" was skipped, so it did not run`);
    }
  }
  // Every failing case the title filter selected, siblings included; only the exact one is named.
  const failing = failingCasesOf(failed, { title, expect });
  if (failing !== undefined) return failing;
  return run.passed ? { kind: 'passed' } : unexplained;
}

const spelled = (sent: string, path: string): string =>
  sent === path ? sent : `${sent} (${path})`;

type PuniNormalizedPath =
  | { readonly kind: 'inside'; readonly sent: string; readonly path: string }
  | { readonly kind: 'outside'; readonly problem: string };

// One normalizer for newTestFiles, selectors and overlays: what the judge accepts, prove runs.
function normalizedPath(sent: string): PuniNormalizedPath {
  const path = posix.normalize(sent);
  if (
    sent === '' ||
    posix.isAbsolute(path) ||
    path === '.' ||
    path === '..' ||
    path.startsWith('../')
  ) {
    return {
      kind: 'outside',
      problem: `${spelled(sent, path)} is not a path inside the repository`,
    };
  }
  return { kind: 'inside', sent, path };
}

type PuniPlacedPath<Placed> =
  | (Extract<PuniNormalizedPath, { readonly kind: 'inside' }> & { readonly placed: Placed })
  | { readonly kind: 'outside'; readonly problem: string };

function placedPaths<Placed>(
  sent: readonly Placed[],
  pathOf: (placed: Placed) => string,
): readonly PuniPlacedPath<Placed>[] {
  const first = new Map<string, string>();
  return sent.map((placed) => {
    const normalized = normalizedPath(pathOf(placed));
    if (normalized.kind === 'outside') return normalized;
    const earlier = first.get(normalized.path);
    if (earlier !== undefined) {
      return {
        kind: 'outside',
        problem: `${spelled(normalized.sent, normalized.path)} names the same file as ${earlier}`,
      };
    }
    first.set(normalized.path, normalized.sent);
    return { ...normalized, placed };
  });
}

function ownSerialiser(): PuniSerialiser {
  let turn: Promise<unknown> = Promise.resolve();
  return <Value>(step: () => Promise<Value>): Promise<Value> => {
    const next = turn.then(step, step);
    turn = settled(next);
    return next;
  };
}

/**
 * `bun test` at a commit under {@link checkedEnvironment}, as the host user, unisolated (replays
 * reach what that user can); broken past `timeLimit`. The case is the one with the selector's
 * unredacted JUnit title, listed first; a describe, partial or shared title is broken. Output
 * passes corj.scrubText. The result retains the named case and its diagnostic match for base-side proof.
 * Paths, modes, ids and added contents come from Git ({@link treeDifferencesOf}).
 */
export function createGitTestRuns(options: PuniGitTestRunOptions = {}): ports.PuniTestRuns {
  const timeLimit = options.timeLimit ?? commandTimeLimit;
  const inTurn = options.inTurn ?? ownSerialiser();
  const runTestCommand = options.runCommand ?? runCommand;
  const workingTreeDigest =
    options.workingTreeDigest ??
    createWorkingTreeDigest({ processRunner: createBunProcessRunner() });

  const closeScratch = async ({
    source,
    directory,
  }: Pick<ports.PuniScratch, 'source' | 'directory'>): Promise<void> => {
    try {
      await inTurn(() =>
        gitText(source.root, ['worktree', 'remove', '--force', '--force', directory]),
      );
    } finally {
      fs.rmSync(dirname(directory), { recursive: true, force: true });
    }
  };

  const openScratch = async (source: ports.PuniTestSource): Promise<ports.PuniScratch> => {
    const directory = join(fs.mkdtempSync(join(tmpdir(), 'puni-test-run-')), 'checkout');
    try {
      await inTurn(() =>
        gitText(source.root, ['worktree', 'add', '--quiet', '--detach', directory, source.commit]),
      );
    } catch (cause) {
      fs.rmSync(dirname(directory), { recursive: true, force: true });
      throw cause;
    }
    try {
      if (source.snapshot !== undefined) {
        workingTreeDigest.replay(directory, source.commit, source.snapshot);
      }
      const reviewed = source.snapshot?.ref ?? source.commit;
      const tree = await gitText(source.root, [
        'rev-parse',
        '--verify',
        '--end-of-options',
        `${reviewed}^{tree}`,
      ]);
      await prepareDependencies(source.root, directory, ambientEnvironment());
      return { source, directory, tree };
    } catch (cause) {
      await closeScratch({ source, directory });
      throw cause;
    }
  };

  const inWorktree = async <Value>(
    source: ports.PuniTestSource,
    work: (directory: string) => Promise<Value>,
  ): Promise<Value> => {
    const scratch = await openScratch(source);
    try {
      return await work(scratch.directory);
    } finally {
      await closeScratch(scratch);
    }
  };

  return {
    openScratch,
    differences: treeDifferencesOf,
    closeScratch,

    async run(request: ports.PuniTestRequest): Promise<ports.PuniTestOutcome> {
      const { source, selector, files, expect, expectedCase } = request;
      const selected = normalizedPath(selector.file);
      if (selected.kind === 'outside') return brokenBecause(selected.problem);
      const overlay = placedPaths(files, ({ path }) => path);
      const overlaid = overlay.filter((placed) => placed.kind === 'inside');
      const misplaced = overlay.find((placed) => placed.kind === 'outside');
      if (misplaced !== undefined) return brokenBecause(misplaced.problem);
      const problem = ports.testExpectationProblem(selector, request);
      if (problem !== undefined) return brokenBecause(problem);
      const title = selector.kind === 'case' ? selector.title : expectedCase;
      const normalized: ports.PuniTestSelector = { ...selector, file: selected.path };
      return inWorktree(source, async (directory) => {
        for (const { path, placed } of overlaid) {
          fs.mkdirSync(dirname(join(directory, path)), { recursive: true });
          fs.writeFileSync(join(directory, path), placed.content);
        }
        const report = join(directory, '..', 'test-report.xml');
        const started = performance.now();
        const run = await runTestCommand(
          directory,
          testCommand(normalized, report),
          checkedEnvironment(ambientEnvironment()),
          timeLimit,
        );
        if (performance.now() - started >= timeLimit) {
          return brokenBecause(`it was killed at the time limit of ${String(timeLimit / 1000)} s`);
        }
        const xml = fs.existsSync(report) ? fs.readFileSync(report, 'utf8') : undefined;
        return testOutcomeOf(normalized, { title, expect }, xml, run);
      });
    },

    async newTestFiles(
      source: ports.PuniTestSource,
      paths: readonly string[],
    ): Promise<ports.PuniNewTestFiles> {
      await gitText(source.root, ['cat-file', '-e', `${source.commit}^{commit}`]);
      const problems: string[] = [];
      const accepted: ports.PuniAcceptedTestFile[] = [];
      for (const placed of placedPaths(paths, (path) => path)) {
        if (placed.kind === 'outside') {
          problems.push(placed.problem);
          continue;
        }
        const { sent, path } = placed;
        const named = spelled(sent, path);
        if (!ports.isTestFile(path)) problems.push(`${named} is not a test file`);
        else if (
          (await git(source.root, ['cat-file', '-e', `${source.commit}:${path}`])).code === 0
        ) {
          problems.push(`${named} is already at ${source.commit}`);
        } else if (
          source.snapshot !== undefined &&
          workingTreeDigest.holds(source.root, source.snapshot.ref, path)
        ) {
          problems.push(`${named} is already in the reviewed working tree`);
        } else accepted.push({ sent, path });
      }
      return { problems, accepted };
    },
  };
}
