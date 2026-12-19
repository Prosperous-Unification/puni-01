import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

function run(
  args: string[],
  { cwd, env }: { readonly cwd?: string; readonly env?: Readonly<Record<string, string>> } = {},
): number {
  const child = Bun.spawnSync(args, {
    ...(cwd === undefined ? {} : { cwd }),
    ...(env === undefined ? {} : { env: { ...process.env, ...env } }),
    stdin: 'inherit',
    stdout: 'inherit',
    stderr: 'inherit',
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
  const state = dirname(
    capture(['git', 'rev-parse', '--path-format=absolute', '--git-common-dir']),
  );
  const registry: unknown = JSON.parse(readFileSync(join(state, 'puni.json'), 'utf8'));
  const remote = recordsRemoteOf(registry);
  const records = join(dirname(state), basename(remote).replace(/\.git$/u, ''));
  if (!existsSync(join(records, '.git'))) {
    return { skipped: `${records}: clone ${remote} there, beside ${state}, then rerun` };
  }
  const hooks = capture([
    'git',
    '-C',
    records,
    'rev-parse',
    '--path-format=absolute',
    '--git-path',
    'hooks',
  ]);
  const scripts = Object.entries(recordsHooksOf(state));
  for (const [name] of scripts) {
    const hook = join(hooks, name);
    if (existsSync(hook) && !readFileSync(hook, 'utf8').includes('bun run records:hook')) {
      return {
        skipped: `${hook}: a ${name} hook puni did not write is there; merge its commands into it by hand`,
      };
    }
  }
  mkdirSync(hooks, { recursive: true });
  for (const [name, script] of scripts) {
    const hook = join(hooks, name);
    if (!existsSync(hook) || readFileSync(hook, 'utf8') !== script) writeFileSync(hook, script);
    chmodSync(hook, 0o755);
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

/** This checkout's root, where the gate starts the parts it runs. */
const workspaceRoot = join(import.meta.dir, '..');

/** The puni CLI's entry point in this checkout, as a decoded path, so one with a space starts. */
const cliEntrypoint = join(workspaceRoot, 'apps', 'puni', 'cli', 'src', 'entrypoint.ts');

/**
 * The shared test services library, which only test-target and a gate under the marker without its
 * fingerprint load: the Git hooks and the other tasks run on node built-ins alone.
 */
async function loadTestServices() {
  // eslint-disable-next-line no-restricted-syntax -- the Git hooks and the other workspace tasks run without installed dependencies, so only test-target and the marked gate without a fingerprint may load a workspace package
  return import('@puni-monorepo/shared-test-services');
}

/** The value of `name` in this process's environment, an empty one counting as unset. */
function readSetVariable(name: string): string | undefined {
  const value = Bun.env[name];
  return value === undefined || value === '' ? undefined : value;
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
  if (!(await pinFile.exists())) {
    throw new Error('.bun-version is missing; bun run bun:pin writes this Bun into it');
  }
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
  writeFileSync('.bun-version', `${version}\n`);
  console.log(`bun:pin: .bun-version and bun-types are now Bun ${version}`);
  console.log(
    `bun:pin: the nodes run the same Bun: set bun in infra/ansible/versions.json to ${version}, with the checksum of bun-linux-x64.zip from the release's SHASUMS256.txt`,
  );
  return 0;
}

function bunVersion(): string {
  const revision = capture(['bun', '--revision']);
  return revision.replace(/\+.*$/u, '');
}

async function dispatch(): Promise<number> {
  const [, , task = '(missing)', ...args] = Bun.argv;
  switch (task) {
    case 'gate': {
      if (args.length === 0) throw new Error('name the gate parts to run');
      const marker = readSetVariable('PUNI_TEST_SERVICES_TARGET');
      const fingerprint = readSetVariable('PUNI_TEST_SERVICES_FINGERPRINT');
      if (marker !== undefined && fingerprint === undefined) {
        // Under the marker, services run sets the fingerprint before any part starts Nx, so each
        // cached test target is keyed on the services it uses; it runs this gate again, outermost.
        const testServices = await loadTestServices();
        const argv = testServices.gateRunOf({
          parts: args,
          marker,
          fingerprint,
          entrypoint: cliEntrypoint,
        });
        if (argv !== undefined) return run([...argv], { cwd: workspaceRoot });
      }
      // A part may itself be a gate; only the outermost prints the remedies, once. Under the
      // marker the parts get the lease scope session, whatever scope this gate inherited (services
      // run gives its command the scope command), so a direct bun test among them takes a nested
      // lease of its own through the bun shim instead of using the gate's. Bun starts a child with
      // the environment this process started with, so the parts are given theirs.
      const outermost = Bun.env['PUNI_GATE_NESTED'] !== '1';
      const partVariables = {
        PUNI_GATE_NESTED: '1',
        ...(marker === undefined ? {} : { PUNI_TEST_LEASE_SCOPE: 'session' }),
      };
      for (const part of args) {
        if (Bun.env['PUNI_GATE_CAPTURE'] === '1') console.log(`gate: starting ${part}`);
        const code = run(['bun', 'run', part], { env: partVariables });
        if (code !== 0) {
          if (outermost) console.error(gateFailed(part));
          return code;
        }
      }
      return 0;
    }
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
    case 'test-target': {
      // Every Nx test, test-integration and test-browser command: its words in its directory,
      // under services run when PUNI_TEST_SERVICES_TARGET is set, so each holds its own lease.
      const [directory, ...words] = args;
      const testServices = await loadTestServices();
      const { cwd, argv } = testServices.testTargetRunOf({
        directory,
        words,
        marker: Bun.env[testServices.servicesRunVariables.target],
        fingerprint: Bun.env[testServices.servicesRunVariables.fingerprint],
        entrypoint: cliEntrypoint,
      });
      return run([...argv], { cwd });
    }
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
      writeFileSync(path, child.stdout);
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

try {
  process.exitCode = await dispatch();
} catch (error) {
  console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
