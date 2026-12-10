import { appendFileSync } from 'node:fs';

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

const emptySha = '0000000000000000000000000000000000000000';
const now = () => Math.floor(Date.now() / 1000);
const save = (assignment: string) => {
  appendFileSync(required('GITHUB_ENV'), `${assignment}\n`);
};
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

function dispatch() {
  const task = Bun.argv[2] ?? '(missing)';
  switch (task) {
    case 'pushed-commits': {
      const before = required('PUSHED_RANGE_BASE');
      const base = before === emptySha ? 'origin/main' : before;
      const ref = required('GITHUB_REF');
      verifyCommit(base);
      checkCommits(
        base,
        required('PUSHED_RANGE_HEAD'),
        ref === 'refs/heads/main' || ref.startsWith('refs/tags/'),
      );
      break;
    }
    case 'smoke': {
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
      run(['bun', 'run', script]);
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
      break;
    }
    default:
      throw new Error(`unknown CI task ${task}`);
  }
}

if (import.meta.main) {
  try {
    dispatch();
  } catch (error) {
    if (error instanceof Error && typeof error.cause === 'number') process.exitCode = error.cause;
    else {
      console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    }
  }
}
