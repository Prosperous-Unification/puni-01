import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

function required(name: string): string {
  const value = Bun.env[name];
  if (!value) throw new Error(`set ${name}`);
  return value;
}

function run(args: string[], options: { stdin?: Buffer; quiet?: boolean } = {}): Buffer {
  const child = Bun.spawnSync(args, {
    ...(options.stdin === undefined ? {} : { stdin: options.stdin }),
    stdout: options.quiet ? 'pipe' : 'inherit',
    stderr: 'inherit',
  });
  if (child.exitCode !== 0) {
    throw new Error(`${args.join(' ')} failed`, { cause: child.signalCode ? 1 : child.exitCode });
  }
  return child.stdout ?? Buffer.alloc(0);
}

/** Private local evidence survives a successful gate. Hosted evidence stays with its job log. */
export function recordObservation(event: Record<string, unknown>) {
  const entry = JSON.stringify(event);
  const log = Bun.env['PUNI_GATE_OBSERVATIONS'];
  if (log) appendFileSync(log, entry + '\n', { mode: 0o600 });
  if (Bun.env['GITHUB_RUN_ID']) console.log('puni observation ' + entry);
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/** A package script is the selection passed by Bun, including its Nx flags. */
export function selectionOf(part: string) {
  const manifest: unknown =
    existsSync('package.json') && JSON.parse(readFileSync('package.json', 'utf8'));
  const scripts = isObject(manifest) && manifest['scripts'];
  const command = isObject(scripts) && scripts[part];
  return typeof command === 'string' ? command : part;
}

/** Read completed tasks and the revision pair in Nx's Git diff from this invocation's private traces. */
export function nxEvidence(profile: string, trace: string, head: string | undefined) {
  const ranges = new Map<string, string[]>();
  if (existsSync(trace)) {
    for (const line of readFileSync(trace, 'utf8').trim().split('\n')) {
      const entry: unknown = JSON.parse(line);
      if (!isObject(entry)) continue;
      const { event, argv } = entry;
      if (
        event === 'start' &&
        Array.isArray(argv) &&
        argv.slice(1, 6).join(' ') === 'diff --name-only --no-renames --relative -z' &&
        argv.length === 8 &&
        argv[7] !== '.'
      ) {
        const pair = argv.slice(6).filter((value): value is string => typeof value === 'string');
        ranges.set(JSON.stringify(pair), pair);
      }
    }
  }
  const [baseRef, headRef] = ranges.size === 1 ? ([...ranges.values()][0] ?? []) : [];
  const base = typeof baseRef === 'string' && /^[a-f0-9]{40}$/u.test(baseRef) ? baseRef : undefined;
  const selectedHead =
    headRef === 'HEAD'
      ? head
      : typeof headRef === 'string' && /^[a-f0-9]{40}$/u.test(headRef)
        ? headRef
        : undefined;
  const events: unknown = existsSync(profile)
    ? JSON.parse(readFileSync(profile, 'utf8'))
    : undefined;
  const tasks = Array.isArray(events)
    ? events.flatMap((entry: unknown) => {
        if (!isObject(entry) || entry['ph'] !== 'X') return [];
        const { name, args, ts, dur } = entry;
        if (
          typeof name !== 'string' ||
          !isObject(args) ||
          typeof args['status'] !== 'string' ||
          typeof ts !== 'number' ||
          typeof dur !== 'number'
        )
          throw new Error('invalid Nx task profile event');
        return [{ task: name, status: args['status'], startMs: ts / 1000, durationMs: dur / 1000 }];
      })
    : undefined;
  return { base, selectedHead, ranges: [...ranges.values()], tasks };
}

const emptySha = '0000000000000000000000000000000000000000';
const now = () => Math.floor(Date.now() / 1000);
const save = (assignment: string) => {
  appendFileSync(required('GITHUB_ENV'), `${assignment}\n`);
};
const hasCommit = (ref: string) =>
  Bun.spawnSync(['git', 'cat-file', '-e', `${ref}^{commit}`], {
    stdout: 'ignore',
    stderr: 'ignore',
  }).exitCode === 0;

/**
 * The base of a pushed range. A new ref starts at main. A force-push replaces `before`: it is
 * fetched while GitHub still serves it, so the commits it replaced are judged too; once it is gone,
 * every commit of the branch since main is judged, and the log says so.
 */
function pushedBase(before: string, head: string): string {
  if (before === emptySha) return 'origin/main';
  if (hasCommit(before)) return before;
  if (
    Bun.spawnSync(['git', 'fetch', '--no-tags', 'origin', before], { stdout: 'ignore' })
      .exitCode === 0
  )
    return before;
  console.error(
    `pushed-commits: ${before}, replaced by a force-push, cannot be fetched; judging the branch from its merge base with origin/main`,
  );
  return run(['git', 'merge-base', 'origin/main', head], { quiet: true }).toString().trim();
}

const verifyCommit = (ref: string) => run(['git', 'cat-file', '-e', `${ref}^{commit}`]);
const checkCommits = (base: string, head: string, merged = false) =>
  run([
    'bun',
    'run',
    'puni',
    'burokrat',
    'check',
    '--commits',
    `${base}..${head}`,
    ...(merged ? ['--merged'] : []),
  ]);

/**
 * Why a session confined as the adapters' tests confine one fails on this host, or undefined when it
 * writes in a scratch directory under /tmp, reads an input under /tmp past the private /tmp and
 * starts a nested sandbox; `confinedCommand` is the adapters', which only the bubblewrap task loads.
 */
const bwrapProfile = '/etc/apparmor.d/bwrap-userns-restrict';

function confinementFailure(
  confinedCommand: (
    bwrap: string,
    command: readonly string[],
    mounts: {
      readonly writable: string;
      readonly kept: readonly string[];
      readonly readable: readonly string[];
    },
  ) => readonly string[],
): string | undefined {
  const bwrap = Bun.which('bwrap');
  if (bwrap === null) return 'no bwrap on PATH';
  const scratch = mkdtempSync('/tmp/puni-ci-scratch-');
  const inputs = mkdtempSync('/tmp/puni-ci-input-');
  try {
    const input = join(inputs, 'input.json');
    // Codex runs its tool commands in a sandbox of its own, nested in the confined session.
    const nested = `'${bwrap}' --ro-bind / / --dev /dev --proc /proc -- true`;
    writeFileSync(input, 'read');
    const probe = Bun.spawnSync(
      [
        ...confinedCommand(bwrap, ['sh', '-c', `cat '${input}' > probe && ${nested}`], {
          writable: scratch,
          kept: [],
          readable: [input],
        }),
      ],
      { stderr: 'pipe' },
    );
    if (probe.exitCode !== 0) return `bwrap failed: ${probe.stderr.toString().trim()}`;
    if (readFileSync(join(scratch, 'probe'), 'utf8') !== 'read') return 'bwrap wrote no probe';
    return undefined;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
    rmSync(inputs, { recursive: true, force: true });
  }
}

/** The partitions whose pull requests the gate job holds until gate:integration passed. */
const integrationPartitions = ['user-platform', 'ui'];

/**
 * Whether the integration job must run: always on main and in the merge queue, and on a pull request
 * when Nx finds a project of those partitions affected.
 */
function needsIntegration(): boolean {
  if (required('GITHUB_EVENT_NAME') !== 'pull_request') return true;
  verifyCommit(required('NX_BASE'));
  const projects = integrationPartitions.flatMap((partition) => [
    `libs/puni/${partition}/*`,
    `apps/puni/${partition}/*`,
  ]);
  const show = ['bunx', '--no-install', 'nx', 'show', 'projects', '--affected', '--json'];
  const shown = run([...show, `--projects=${projects.join(',')}`], { quiet: true }).toString();
  const affected: unknown = JSON.parse(shown);
  if (!Array.isArray(affected)) throw new Error(`nx show projects printed no list: ${shown}`);
  return affected.length > 0;
}

/**
 * `integration-partition <dialect> <auth-1|auth-2|rest>` runs one hosted matrix cell.
 * Nx owns auth discovery, cwd, timeout and agent environment. Only Bun's native shard changes.
 * Rest runs serially against shared services and attempts every browser target even when an
 * integration target fails, so one run reports failures from both groups.
 */
function runIntegrationPartition(
  coordinate: readonly string[],
  runObserved: typeof import('./workspace').runObserved,
): number {
  const [dialect, partition] = coordinate;
  if (
    coordinate.length !== 2 ||
    (dialect !== 'sqlite' && dialect !== 'postgres') ||
    (partition !== 'auth-1' && partition !== 'auth-2' && partition !== 'rest')
  ) {
    throw new Error(
      `invalid integration coordinate ${JSON.stringify(coordinate)}; expected <sqlite|postgres> <auth-1|auth-2|rest>`,
    );
  }
  const auth = 'puni-user-platform-auth';
  const runNx = (args: readonly string[]) => {
    const command = ['bunx', '--no-install', 'nx', ...args, '--output-style=static'];
    return runObserved(command, command.join(' '), {
      PUNI_TEST_DIALECT: dialect,
      PUNI_GATE_COORDINATE: coordinate.join('/'),
    });
  };
  if (partition !== 'rest') {
    const shard = partition === 'auth-1' ? '1/2' : '2/2';
    return runNx(['run', `${auth}:test-integration`, `--args=--shard=${shard}`]);
  }
  const serial = ['run-many', '--parallel=1', '-t'];
  const integration = runNx([...serial, 'test-integration', `--exclude=${auth}`]);
  const browser = runNx([...serial, 'test-browser']);
  return integration || browser;
}

// The aggregate result job runs ci.ts alone, without a checkout of the workspace script.
const observationCommands = () =>
  // eslint-disable-next-line no-restricted-syntax -- only jobs executing workspace commands have this file
  import('./workspace');

async function dispatch() {
  const task = Bun.argv[2] ?? '(missing)';
  switch (task) {
    case 'provision-admission': {
      // Run the managed host's bootstrap verbatim on the disposable runner.
      const role = join(import.meta.dir, '../infra/ansible/roles/agent_host/tasks/main.yml');
      const tasks = Bun.YAML.parse(readFileSync(role, 'utf8'));
      if (!Array.isArray(tasks)) throw new Error(`missing tasks in ${role}`);
      const step: unknown = tasks.find(
        (entry: unknown) =>
          typeof entry === 'object' &&
          entry !== null &&
          'register' in entry &&
          entry.register === 'agent_host_admission',
      );
      const command =
        typeof step === 'object' && step !== null && 'ansible.builtin.command' in step
          ? step['ansible.builtin.command']
          : undefined;
      if (
        typeof command !== 'object' ||
        command === null ||
        !('stdin' in command) ||
        typeof command.stdin !== 'string' ||
        !('creates' in command) ||
        typeof command.creates !== 'string'
      )
        throw new Error(`missing agent_host_admission bootstrap in ${role}`);
      const directory = Bun.argv[3] ?? command.creates;
      const privilege = Bun.argv[3] === undefined ? ['sudo'] : [];
      if (privilege.length) run(['sudo', 'install', '-d', '-m', '0755', dirname(directory)]);
      else mkdirSync(dirname(directory), { recursive: true });
      run([...privilege, process.execPath, 'run', '-', directory], {
        stdin: Buffer.from(command.stdin),
      });
      if (Bun.argv[3] === undefined) {
        run([
          'sudo',
          'chgrp',
          run(['id', '-g'], { quiet: true }).toString().trim(),
          ...['heavy.sqlite', 'heavy.sqlite-journal'].map((name) => join(directory, name)),
        ]);
      }
      break;
    }
    case 'pushed-commits': {
      const head = required('PUSHED_RANGE_HEAD');
      const base = pushedBase(required('PUSHED_RANGE_BASE'), head);
      const ref = required('GITHUB_REF');
      verifyCommit(base);
      checkCommits(base, head, ref === 'refs/heads/main' || ref.startsWith('refs/tags/'));
      break;
    }
    case 'smoke': {
      if (Bun.env['RUNNER_ENVIRONMENT'] === 'github-hosted')
        run([process.execPath, import.meta.path, 'provision-admission']);
      let base = required('NX_BASE');
      const head = required('NX_HEAD');
      if (base === emptySha) {
        base = run(['git', 'merge-base', 'origin/main', head], { quiet: true }).toString().trim();
      } else if (Bun.spawnSync(['git', 'cat-file', '-e', `${base}^{commit}`]).exitCode !== 0) {
        run(['git', 'fetch', '--no-tags', 'origin', base]);
      }
      const changed = run(
        ['git', '-c', 'core.quotePath=false', 'diff', '--no-renames', '--name-only', base, head],
        { quiet: true },
      );
      run(['bun', 'run', 'gate:smoke', '--stdin'], { stdin: changed });
      break;
    }
    case 'merge-group': {
      const base = required('MERGE_GROUP_BASE');
      verifyCommit(base);
      checkCommits(base, 'HEAD');
      break;
    }
    case 'part': {
      const affected = required('GITHUB_EVENT_NAME') === 'pull_request';
      if (affected) verifyCommit(required('NX_BASE'));
      const command = required(affected ? 'GATE_AFFECTED' : 'GATE_WHOLE');
      const script = /^bun run ([\w:-]+)$/u.exec(command)?.[1];
      if (script === undefined) throw new Error(`invalid gate command ${command}`);
      process.exitCode = (await observationCommands()).runGatePart(script);
      break;
    }
    // The adapters' tests start a real bwrap, and one nested in it; a runner whose AppArmor refuses
    // unprivileged user namespaces is opened to them only when the probe shows it must be.
    case 'bubblewrap': {
      run(['sudo', 'apt-get', 'update']);
      run(['sudo', 'apt-get', 'install', '-y', 'bubblewrap']);
      const { confinedCommand } =
        // eslint-disable-next-line no-restricted-syntax -- the gate job runs the other ci.ts tasks without installed dependencies, so only this task may load a workspace package
        await import('@puni-monorepo/shared-adapters');
      if (confinementFailure(confinedCommand) === undefined) break;
      run(['sudo', 'sysctl', '-w', 'kernel.apparmor_restrict_unprivileged_userns=0']);
      // Ubuntu's profile for bwrap confines its children so that none opens a namespace of its own.
      if (confinementFailure(confinedCommand) !== undefined && existsSync(bwrapProfile)) {
        run(['sudo', 'apparmor_parser', '-R', bwrapProfile]);
      }
      const failure = confinementFailure(confinedCommand);
      if (failure !== undefined) throw new Error(`no confined session on this runner: ${failure}`);
      break;
    }
    case 'check-integration-fixtures':
      required('PUNI_TEST_POSTGRES_URL');
      required('PUNI_TEST_KEYCLOAK_URL');
      break;
    case 'integration-partition':
      process.exitCode = runIntegrationPartition(
        Bun.argv.slice(3),
        (await observationCommands()).runObserved,
      );
      break;
    case 'integration-needed': {
      const needed = String(needsIntegration());
      appendFileSync(required('GITHUB_OUTPUT'), `needed=${needed}\n`);
      console.log(`gate:integration needed: ${needed}`);
      break;
    }
    case 'chromium': {
      const install = ['playwright', 'install', '--with-deps', '--only-shell', 'chromium'];
      run(['bunx', '--no-install', ...install]);
      break;
    }
    case 'start':
      if (required('GATE_PART') === 'postgres') {
        save('PUNI_TEST_POSTGRES_URL=postgres://postgres@127.0.0.1:5432/postgres');
      }
      save(`GATE_STARTED=${String(now())}`);
      break;
    case 'time-budget': {
      const elapsed = now() - Number(required('GATE_STARTED'));
      const budget = Number(required('GATE_BUDGET'));
      const part = required('GATE_PART');
      if (!Number.isFinite(elapsed) || !Number.isFinite(budget)) {
        throw new Error('GATE_STARTED and GATE_BUDGET must be numbers');
      }
      if (elapsed > budget) {
        throw new Error(
          `gate part ${part} took ${String(elapsed)} s, over its budget of ${String(budget)} s, under its ${required('GATE_MINUTES')}-minute cap; make the part faster or split it`,
        );
      }
      console.log(`gate part ${part} took ${String(elapsed)} s of its ${String(budget)} s budget`);
      break;
    }
    case 'result': {
      const parts = required('PARTS');
      if (parts !== 'success')
        throw new Error(`the gate parts ended ${parts}; the failed part's job names the failure`);
      const needed = Bun.env['INTEGRATION_NEEDED'];
      if (needed !== 'true' && needed !== 'false') {
        throw new Error(
          'the integration-needed job did not say whether gate:integration must run; its log names the failure',
        );
      }
      const integration = required('INTEGRATION');
      if (integration !== (needed === 'true' ? 'success' : 'skipped')) {
        throw new Error(
          `the integration job ended ${integration}, needed: ${needed}; its partition's job names the failure`,
        );
      }
      break;
    }
    default:
      throw new Error(`unknown CI task ${task}`);
  }
}

if (import.meta.main) {
  void dispatch().catch((error: unknown) => {
    if (error instanceof Error && typeof error.cause === 'number') process.exitCode = error.cause;
    else {
      console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    }
  });
}
