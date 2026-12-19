import { nxEvidence, recordObservation, selectionOf } from './ci';
import { tmpdir } from 'node:os';
import * as fs from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';

const gitValue = (args: string[], env = Bun.env) => {
  const child = Bun.spawnSync(['git', ...args], { env, stderr: 'pipe' });
  return child.exitCode === 0 ? child.stdout.toString().trim() : undefined;
};

function effectiveTree(scratch: string) {
  if (gitValue(['status', '--porcelain', '--untracked-files=all']) === '')
    return gitValue(['rev-parse', 'HEAD^{tree}']);
  const objects = gitValue(['rev-parse', '--path-format=absolute', '--git-path', 'objects']);
  if (!objects) return undefined;
  const privateObjects = join(scratch, 'objects');
  fs.mkdirSync(privateObjects, { recursive: true });
  const env = {
    ...Bun.env,
    GIT_INDEX_FILE: join(scratch, 'index'),
    GIT_OBJECT_DIRECTORY: privateObjects,
    GIT_ALTERNATE_OBJECT_DIRECTORIES: objects,
  };
  if (
    gitValue(['read-tree', 'HEAD'], env) === undefined ||
    gitValue(['add', '-A'], env) === undefined
  )
    return undefined;
  return gitValue(['write-tree'], env);
}

/** Run the existing command once. A fresh Nx profile counts completions even under static-failures-only output. */
export function runObserved(args: string[], selection: string, env: Record<string, string> = {}) {
  const hostedRunId = Bun.env['GITHUB_RUN_ID'];
  const runsNx = /^(?:nx (?:affected|run|run-many) |bunx --no-install nx )/u.test(selection);
  const root = Bun.env['PUNI_GATE_ROOT'] ?? Bun.env['GITHUB_WORKSPACE'];
  const observing = Bun.env['PUNI_GATE_OBSERVATIONS'] || hostedRunId;
  if (!observing || !runsNx || (root && root !== process.cwd())) return run(args, { env });
  const scratch = fs.mkdtempSync(join(tmpdir(), 'puni-nx-'));
  try {
    const trace = join(scratch, 'git.jsonl');
    const profile = join(scratch, 'profile.json');
    const tree = effectiveTree(scratch);
    const headOf = (ref: string) => gitValue(['rev-parse', ref]);
    const head = headOf('HEAD');
    const isCommittedTree = !!tree && tree === headOf('HEAD^{tree}');
    const stage = Bun.env['PUNI_GATE_STAGE'];
    const actual = { ...Bun.env, ...env };
    const { NX_BASE: nxBase, NX_HEAD: nxHead } = actual;
    const isPinned = isCommittedTree && head === nxHead && nxBase === actual['PUNI_GATE_BASE'];
    const hasServices = Object.keys(actual).some((name) => name.startsWith('PUNI_TEST_'));
    const staticTask = /^nx affected -t(?: (?:lint|typecheck|build))+$/u;
    const canReuse =
      stage === 'candidate' && isPinned && !hasServices && staticTask.test(selection);
    delete actual['PUNI_GATE_OBSERVATIONS'];
    const location =
      /^(PWD|PATH|INIT_CWD|npm_config_local_prefix|npm_package_json|PUNI_GATE_ROOT)$/u;
    const normalized = Object.entries(actual).map(([name, value]) => [
      name,
      location.test(name) ? value?.split(dirname(process.cwd())) : value,
    ]);
    const proofKey = canReuse
      ? Bun.SHA256.hash(JSON.stringify([selection, args, tree, normalized]), 'hex')
      : undefined;
    const local = '.nx/delivery/' + (proofKey ?? 'uncached');
    const started = Date.now();
    const code = run(args, {
      env: {
        ...env,
        ...(stage && {
          NX_SKIP_NX_CACHE: proofKey ? (actual['NX_SKIP_NX_CACHE'] ?? 'false') : 'true',
          NX_DAEMON: 'false',
          NX_DISABLE_REMOTE_CACHE: 'true',
          NX_CACHE_DIRECTORY: local + '/cache',
          NX_WORKSPACE_DATA_DIRECTORY: local + '/data',
        }),
        NX_PROFILE: relative(process.cwd(), profile),
        ...(selection.startsWith('nx affected ') && { GIT_TRACE2_EVENT: trace }),
      },
    });
    const ended = Date.now();
    const evidence = nxEvidence(profile, trace, head);
    const { base, selectedHead, tasks } = evidence;
    const expectedBase = Bun.env['PUNI_GATE_BASE'] ?? Bun.env['NX_BASE'];
    const expectedHead = Bun.env['PUNI_GATE_HEAD'] ?? Bun.env['GITHUB_SHA'];
    recordObservation({
      kind: 'nx',
      selection,
      command: args,
      nxBase,
      nxHead,
      proofKey,
      code,
      expectedBase,
      expectedHead,
      ...evidence,
      head,
      tree,
      rangeMatches:
        tasks !== undefined &&
        !!expectedHead &&
        !!base &&
        base === expectedBase &&
        selectedHead === expectedHead &&
        head === expectedHead &&
        isCommittedTree &&
        gitValue(['status', '--porcelain', '--untracked-files=all']) === '' &&
        head === headOf('HEAD'),
      run: hostedRunId,
      attempt: Bun.env['GITHUB_RUN_ATTEMPT'],
      job: Bun.env['GITHUB_JOB'],
      part: Bun.env['GATE_PART'],
      leaseScope: Bun.env['PUNI_TEST_LEASE_SCOPE'] ?? null,
      coordinate: env['PUNI_GATE_COORDINATE'],
      started,
      ended,
      executions: tasks?.filter((task) => task.status === 'success' || task.status === 'failure')
        .length,
    });
    return code;
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

/** Resolve the package command at the same cwd Bun uses, including gates composed of other parts. */
export function runGatePart(part: string) {
  const hasObservationLog = Boolean(Bun.env['PUNI_GATE_OBSERVATIONS'] || Bun.env['GITHUB_RUN_ID']);
  return runObserved(['bun', 'run', part], hasObservationLog ? selectionOf(part) : part);
}

function run(
  args: string[],
  options: { readonly cwd?: string; readonly env?: Readonly<Record<string, string>> } = {},
): number {
  const child = Bun.spawnSync(args, {
    ...options,
    env: { ...process.env, ...options.env },
    stdio: ['inherit', 'inherit', 'inherit'],
  });
  return child.signalCode ? 1 : child.exitCode;
}

function capture(args: string[]): string {
  const child = Bun.spawnSync(args, { stderr: 'inherit' });
  if (child.exitCode !== 0) throw new Error(`${args.join(' ')} exited ${String(child.exitCode)}`);
  return child.stdout.toString().trim();
}

// The records clone's hooks: pre-commit refuses a staged record the per-file records rules refuse,
// such as a hand-edited score. reference-transaction, which `--no-verify` does not skip, refuses to
// move a branch onto local commits those rules refuse; commits already on origin were judged by the
// records CI, so a pull or fetch is never held up by them.
function recordsHooksOf(state: string): Readonly<Record<string, string>> {
  const check = `cd '${state}' && exec bun apps/puni/cli/src/entrypoint.ts burokrat check --repo system-records`;
  const head = ['#!/bin/sh', `# Written by bun run records:hook in ${state}.`];
  return {
    'pre-commit': [...head, `${check} --staged`, ''].join('\n'),
    'reference-transaction': [
      ...head,
      '[ "$1" = prepared ] || exit 0',
      'zero=$(git hash-object --stdin </dev/null | tr 0-9a-f 0)',
      'while read -r old new ref; do',
      '  case "$ref" in refs/heads/*) ;; *) continue ;; esac',
      '  [ "$new" = "$zero" ] && continue',
      '  upstream="refs/remotes/origin/${ref#refs/heads/}"',
      '  git rev-parse -q --verify "$upstream" >/dev/null || upstream=refs/remotes/origin/main',
      '  git merge-base --is-ancestor "$new" "$upstream" 2>/dev/null && continue',
      '  if [ "$old" = "$zero" ]; then',
      '    old=$(git merge-base "$new" "$upstream" 2>/dev/null) || continue',
      '  fi',
      '  git merge-base --is-ancestor "$new" "$old" && continue',
      `  (${check} --commits "$old..$new") || exit 1`,
      'done',
      '',
    ].join('\n'),
  };
}

// Writes the records clone's hooks; skipped, naming why, with no records clone beside the state
// repository or a hook of that name puni did not write.
function installRecordsHook(): { readonly installed: string } | { readonly skipped: string } {
  const absolutePath = ['rev-parse', '--path-format=absolute'];
  const state = dirname(capture(['git', ...absolutePath, '--git-common-dir']));
  const registry: unknown = JSON.parse(fs.readFileSync(join(state, 'puni.json'), 'utf8'));
  const remote = recordsRemoteOf(registry);
  const records = join(dirname(state), basename(remote).replace(/\.git$/u, ''));
  if (!fs.existsSync(join(records, '.git'))) {
    return { skipped: `${records}: clone ${remote} there, beside ${state}, then rerun` };
  }
  const hooks = capture(['git', '-C', records, ...absolutePath, '--git-path', 'hooks']);
  const scripts = Object.entries(recordsHooksOf(state));
  for (const [name] of scripts) {
    const hook = join(hooks, name);
    if (fs.existsSync(hook) && !fs.readFileSync(hook, 'utf8').includes('bun run records:hook')) {
      return {
        skipped: `${hook}: a ${name} hook puni did not write is there; merge its commands into it by hand`,
      };
    }
  }
  fs.mkdirSync(hooks, { recursive: true });
  for (const [name, script] of scripts) {
    const hook = join(hooks, name);
    if (!fs.existsSync(hook) || fs.readFileSync(hook, 'utf8') !== script)
      fs.writeFileSync(hook, script);
    fs.chmodSync(hook, 0o755);
  }
  return { installed: hooks };
}

// The records repository's remote in a puni.json registry, which every state repository names.
function recordsRemoteOf(registry: unknown): string {
  const repos =
    typeof registry === 'object' && registry !== null && 'all-repos' in registry
      ? registry['all-repos']
      : undefined;
  const found = Array.isArray(repos)
    ? (repos as readonly { type?: unknown; remote?: { url?: unknown } }[]).find(
        (repo) => repo.type === 'system-records',
      )
    : undefined;
  const url = found?.remote?.url;
  if (typeof url !== 'string')
    throw new Error('puni.json: name the system-records remote in all-repos');
  return url;
}

/**
 * What a failing gate part prints last: the gate's remedies live in the output an agent reads at the
 * moment it fails, not in a page it must find.
 */
function gateFailed(part: string): string {
  return [
    `gate: ${part} failed.`,
    'fix: an Nx task names itself above; re-run it alone with bunx nx run <project>:<target> --output-style=static.',
    'fix: a puni burokrat check finding says its remedy; do what it says.',
    'Fix the work, not the check: raising a budget, skipping a test or disabling a rule weakens the gate, which only the owner decides.',
  ].join('\n');
}

function withRemedy(args: string[], remedy: string): number {
  const code = run(args);
  if (code !== 0) console.error(`fix: ${remedy}`);
  return code;
}

const dialects: readonly string[] = ['sqlite', 'postgres'];

/**
 * `gate:integration`: every project's `test-integration` and `test-browser` target, once for each
 * dialect or only for those named. A test reads its dialect from `PUNI_TEST_DIALECT`, and its
 * services from `PUNI_TEST_POSTGRES_URL` and `PUNI_TEST_KEYCLOAK_URL`, whose user is Keycloak's
 * administrator; a test starts the service no variable names. One target runs at a time, since all
 * of them share those services.
 */
function testIntegration(named: readonly string[]): number {
  const unknown = named.filter((dialect) => !dialects.includes(dialect));
  if (unknown.length > 0) {
    throw new Error(
      `gate:integration: no dialect ${unknown.join(', ')}; name ${dialects.join(' or ')}, or none to run both`,
    );
  }
  const targets = ['run-many', '-t', 'test-integration', 'test-browser'];
  const failed = (named.length === 0 ? dialects : named).filter((dialect) => {
    console.log(`gate:integration: dialect ${dialect}`);
    const args = ['bunx', '--no-install', 'nx', ...targets, '--parallel=1'];
    const env = { PUNI_TEST_DIALECT: dialect };
    return run([...args, '--output-style=static'], { env }) !== 0;
  });
  for (const dialect of failed) {
    console.error(
      `gate:integration: failed on ${dialect}; re-run a target Nx names above alone with PUNI_TEST_DIALECT=${dialect} bunx nx run <project>:<target> --output-style=static`,
    );
  }
  return failed.length === 0 ? 0 : 1;
}

async function checkBun(version: string): Promise<void> {
  const pinFile = Bun.file('.bun-version');
  if (!(await pinFile.exists()))
    throw new Error('.bun-version is missing; bun run bun:pin writes this Bun into it');
  const pin = (await pinFile.text()).trim();
  const order = Bun.semver.order(version, pin);
  if (order < 0) {
    throw new Error(
      `this Bun ${version} is older than ${pin} in .bun-version, whose features the code may use; install Bun ${pin} or newer, as with bun upgrade`,
    );
  }
  if (order === 0) return;
  const detail = version.includes('-')
    ? '; bun run bun:pin pins only a release, which bun upgrade --stable installs'
    : '; adopt it with bun run bun:pin';
  console.error(
    `bun: this Bun ${version} is ${version.includes('-') ? 'a prerelease, ' : ''}newer than ${pin} in .bun-version${detail}`,
  );
}

function pinBun(version: string): number {
  if (version.includes('-')) {
    throw new Error(
      `this Bun ${version} is a prerelease; bun:pin pins only a released Bun, which bun upgrade --stable installs`,
    );
  }
  const code = run(['bun', 'add', '--exact', `bun-types@${version}`]);
  if (code !== 0) return code;
  fs.writeFileSync('.bun-version', `${version}\n`);
  console.log(`bun:pin: .bun-version and bun-types are now Bun ${version}`);
  console.log(
    `bun:pin: the nodes run the same Bun: set bun in infra/ansible/versions.json to ${version}, with the checksum of bun-linux-x64.zip from the release's SHASUMS256.txt`,
  );
  return 0;
}

const bunVersion = () => capture(['bun', '--revision']).replace(/\+.*$/u, '');

async function dispatch(): Promise<number> {
  const [, , task = '(missing)', ...args] = Bun.argv;
  switch (task) {
    case 'gate':
      if (args.length === 0) throw new Error('name the gate parts to run');
      {
        // A part may itself be a gate; only the outermost prints the remedies, once.
        const outermost = Bun.env['PUNI_GATE_NESTED'] !== '1';
        if (outermost && Bun.env['PUNI_GATE_ROOT'] === process.cwd()) {
          const leaseScope = Bun.env['PUNI_TEST_LEASE_SCOPE'] ?? null;
          recordObservation({ kind: 'gate-entry', at: Date.now(), leaseScope });
        }
        process.env['PUNI_GATE_NESTED'] = '1';
        for (const part of args) {
          if (Bun.env['PUNI_GATE_CAPTURE'] === '1') console.log(`gate: starting ${part}`);
          const code = runGatePart(part);
          if (code !== 0) {
            if (outermost) console.error(gateFailed(part));
            return code;
          }
        }
      }
      return 0;
    case 'bun-check':
      await checkBun(bunVersion());
      return 0;
    case 'bun-pin':
      return pinBun(bunVersion());
    case 'format':
      return withRemedy(['bun', 'fmt', '--check'], 'run bun run fix');
    case 'dead-code':
      return withRemedy(
        ['bunx', '--no-install', 'knip', '--no-progress'],
        'delete the unused code, or drop the export of what only its own file uses; a file run by path, not imported, is an entry in knip.jsonc',
      );
    case 'commits': {
      const base = Bun.env['NX_BASE'];
      if (!base)
        throw new Error('NX_BASE: set NX_BASE to the base of the range, as NX_BASE=origin/main');
      return run(['bun', 'run', 'puni', 'burokrat', 'check', '--commits', `${base}..HEAD`]);
    }
    case 'last-commit': {
      // The post-commit hook: the commit checks CI runs on a pull request, on the commit just made,
      // so a missing Docs line or a credential shows in the output of git commit itself.
      const parent = Bun.spawnSync(['git', 'rev-parse', '-q', '--verify', 'HEAD~1'], {
        stdout: 'ignore',
      });
      if (parent.exitCode !== 0) return 0;
      const code = run(['bun', 'run', 'puni', 'burokrat', 'check', '--commits', 'HEAD~1..HEAD']);
      if (code !== 0) {
        console.error(
          'fix: this commit fails the check CI runs on it; fix it and git commit --amend',
        );
      }
      return code;
    }
    case 'lint-fast': {
      const help = Bun.spawnSync(['bun', 'lint', '--help']);
      if (!help.stdout.toString().includes('Find and fix problems')) {
        console.error('gate:lint:fast: this Bun has no bun lint, so ESLint judges alone');
        return 0;
      }
      return run(['bun', 'lint', '--type-aware', '--allow-unsupported']);
    }
    case 'test-postgres':
      if (!Bun.env['PUNI_TEST_POSTGRES_URL']) {
        throw new Error(
          'PUNI_TEST_POSTGRES_URL: set PUNI_TEST_POSTGRES_URL to a PostgreSQL database its tests may empty',
        );
      }
      return run([
        'bun',
        'test',
        '--timeout=20000',
        'libs/puni/shared/testing/src/run-stores-contract.test.ts',
        'libs/puni/shared/testing/src/empty-postgres-schema.test.ts',
        'libs/puni/user-platform/store/src',
        'libs/puni/user-platform/testing/src/stores.test.ts',
      ]);
    case 'gate:integration':
      return testIntegration(args);
    case 'records-hook': {
      const done = installRecordsHook();
      if ('skipped' in done) throw new Error(done.skipped);
      console.log(
        `records:hook: the hooks in ${done.installed} refuse a record the records rules refuse, --no-verify or not`,
      );
      return 0;
    }
    case 'records-hook-ensure': {
      // Run by lefthook after a checkout or merge: a clone without its records beside it is expected.
      const done = installRecordsHook();
      if ('skipped' in done) console.error(`records:hook: not installed: ${done.skipped}`);
      return 0;
    }
    case 'records-versions': {
      const path = 'libs/puni/shared/records/src/filed-versions.json';
      const child = Bun.spawnSync(['bun', 'run', 'puni', 'burokrat', 'record', 'versions'], {
        stderr: 'inherit',
      });
      if (child.exitCode !== 0) return child.signalCode ? 1 : child.exitCode;
      fs.writeFileSync(path, child.stdout);
      return run(['bun', 'fmt', path]);
    }
    case 'infra-lint': {
      if (!Bun.which('yamllint') || !Bun.which('ansible-lint')) {
        throw new Error(
          'infra:lint needs yamllint and ansible-lint on PATH: in a virtual environment, pip install --require-hashes -r infra/ansible/controller/requirements.txt, then ansible-galaxy collection install -r infra/ansible/controller/collections.yml',
        );
      }
      const code = run(['yamllint', '--strict', '.'], { cwd: 'infra/ansible' });
      return code === 0 ? run(['ansible-lint'], { cwd: 'infra/ansible' }) : code;
    }
    default:
      throw new Error(`unknown workspace task ${task}`);
  }
}

if (import.meta.main)
  try {
    process.exitCode = await dispatch();
  } catch (error) {
    console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
