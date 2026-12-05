import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  removeScratchDirectoriesAfterEach,
  runGit,
  writeRepositoryFile,
} from '@puni-monorepo/shared-testing';
import { callerIsAPerson, type InProcessPuni, openInProcessPuni } from './in-process.test-host';
import { makeStateRepository } from './repository.test-host';

callerIsAPerson();
const scratchDirectories = removeScratchDirectoriesAfterEach();

/**
 * A fake `docker`: it has every image, runs no container, and in place of `ansible-playbook`
 * prints the report in `$FAKE/preview.json` for a preview and `$FAKE/apply-<n>.json` for the
 * n-th apply, logging each run's arguments to `$FAKE/docker.log`.
 */
const fakeDocker = `#!/bin/sh
echo "$*" >> "$FAKE/docker.log"
case "$1" in
  image|build) exit 0 ;;
  ps) exit 0 ;;
  run)
    case "$*" in
      *--syntax-check*|*ansible-lint*) exit 0 ;;
      *--check*) cat "$FAKE/preview.json" ;;
      *)
        n=$(( $(cat "$FAKE/applies" 2>/dev/null || echo 0) + 1 )); echo "$n" > "$FAKE/applies"
        cat "$FAKE/apply-$n.json" ;;
    esac ;;
esac
`;

/** A fake `ssh` that answers `ssh -G` with the address in `$FAKE/address`. */
const fakeSsh = `#!/bin/sh
printf 'user ops\\nhostname %s\\nport 22\\n' "$(cat "$FAKE/address")"
`;

/** A fake `curl` that keeps each body it would send, one per line of `$FAKE/spans.jsonl`. */
const fakeCurl = `#!/bin/sh
while [ $# -gt 0 ]; do [ "$1" = --data-raw ] && echo "$2" >> "$FAKE/spans.jsonl"; shift; done
`;

/** Ansible's JSON report for the node `t1bast1` or `m1bast1`, one task changing or not. */
function report(node: string, changed: boolean, after = 'new'): string {
  return JSON.stringify({
    plays: [
      {
        tasks: [
          {
            task: { name: 'base : Write the config' },
            hosts: { [node]: { changed, diff: { before: 'old', after } } },
          },
        ],
      },
    ],
    stats: { [node]: { changed: changed ? 1 : 0, failures: 0 } },
  });
}

let puni: InProcessPuni;
let root: string;
let fake: string;
const saved: Record<string, string | undefined> = {};
const variables = ['PATH', 'FAKE', 'PUNI_CONFIG_HOME', 'XDG_CACHE_HOME'];

beforeAll(() => {
  puni = openInProcessPuni();
});
afterAll(async () => {
  await puni.close();
});

/**
 * A state repository holding `infra/ansible`, its records beside it with two nodes that are not
 * test machines (`m1bast1`, and `alpha` with no type), a test VMs' inventory naming `t1bast1`,
 * a host configuration naming a collector, and the fakes first on the `PATH`.
 */
beforeEach(() => {
  for (const name of variables) saved[name] = process.env[name];
  root = makeStateRepository(scratchDirectories);
  writeRepositoryFile(root, 'infra/ansible/controller/Containerfile', 'FROM scratch\n');
  writeRepositoryFile(root, 'infra/ansible/playbooks/bast.yml', '- hosts: bast\n');
  runGit(root, ['add', '-A']);
  runGit(root, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'state']);
  const records = join(dirname(root), 'demo-records');
  writeRepositoryFile(records, 'AGENTS.md', '# records\n');
  writeRepositoryFile(
    records,
    'dash/ops/nodes.json',
    JSON.stringify({
      nodes: [
        { name: 'm1bast1', ssh: 'm1bast1', roles: [], type: 'bast' },
        { name: 'alpha', ssh: 'alpha', roles: [] },
      ],
    }),
  );
  fake = scratchDirectories.createDirectory('puni-converge-fake-');
  const cache = join(fake, 'cache');
  mkdirSync(join(cache, 'puni', 'test-vms'), { recursive: true });
  writeFileSync(
    join(cache, 'puni', 'test-vms', 'nodes.json'),
    JSON.stringify({
      nodes: [{ name: 't1bast1', ssh: 't1bast1', roles: [], type: 'bast', test: true }],
    }),
  );
  writeFileSync(join(cache, 'puni', 'test-vms', 'ssh_config'), '');
  mkdirSync(join(fake, 'config'));
  writeFileSync(
    join(fake, 'config', 'telemetry.json'),
    JSON.stringify({ endpoint: 'http://127.0.0.1:4318' }),
  );
  mkdirSync(join(fake, 'bin'));
  for (const [name, script] of [
    ['docker', fakeDocker],
    ['ssh', fakeSsh],
    ['curl', fakeCurl],
  ] as const) {
    writeFileSync(join(fake, 'bin', name), script);
    chmodSync(join(fake, 'bin', name), 0o755);
  }
  writeFileSync(join(fake, 'address'), '127.0.0.1');
  process.env['PATH'] = `${join(fake, 'bin')}:${saved['PATH'] ?? ''}`;
  process.env['FAKE'] = fake;
  process.env['PUNI_CONFIG_HOME'] = join(fake, 'config');
  process.env['XDG_CACHE_HOME'] = cache;
});
afterEach(() => {
  for (const name of variables) {
    const value = saved[name];
    if (value === undefined) Reflect.deleteProperty(process.env, name);
    else process.env[name] = value;
  }
});

/** Sets what the fake Ansible reports for `node`: a preview, then each apply. */
function plays(node: string, applies: readonly boolean[], after = 'new') {
  writeFileSync(join(fake, 'preview.json'), report(node, true, after));
  for (const [index, changed] of applies.entries()) {
    writeFileSync(join(fake, `apply-${String(index + 1)}.json`), report(node, changed));
  }
}

/** The names of every span the fake collector received, in order. */
function spanNames(): string[] {
  const path = join(fake, 'spans.jsonl');
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .trim()
    .split('\n')
    .flatMap(
      (line) =>
        (
          JSON.parse(line) as {
            resourceSpans: { scopeSpans: { spans: { name: string }[] }[] }[];
          }
        ).resourceSpans[0]?.scopeSpans[0]?.spans.map(({ name }) => name) ?? [],
    );
}

/** A person approves the run at `state`: its pause and the digest are read from `said`. */
const approve = (state: string, said: string) => {
  const reply = join(fake, 'approve.json');
  const digest = /digest"?:? ?"?([0-9a-f]{64})/u.exec(said)?.[1];
  const pause = /(?:--pause |"pause":")([^\s"]+)/u.exec(said)?.[1] ?? '';
  writeFileSync(reply, JSON.stringify({ digest }));
  return puni.run(
    [
      ...['workflow', 'submit', '--state', state, '--task', 'approve'],
      ...['--pause', pause, '--result', reply],
    ],
    root,
  );
};

describe('puni dash ops converge, over the real composition with a fake docker', () => {
  test('previews a test VM: the tasks that would change, and their digest', async () => {
    plays('t1bast1', []);
    const run = await puni.run(['dash', 'ops', 'converge', 't1bast1', '--test-vms'], root);
    expect([run.code, run.stderr]).toEqual([0, '']);
    expect(run.stdout).toMatch(
      /^t1bast1 would change 1 tasks:\n {2}base : Write the config\ndigest: [0-9a-f]{64}\n$/u,
    );
    const log = readFileSync(join(fake, 'docker.log'), 'utf8');
    expect(log).toContain('--name puni-converge-t1bast1 --network host');
    expect(log).toContain('--env PUNI_ANSIBLE_TRACING=true');
    expect(log).toContain('--env OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:4318');
    expect(log).toContain('--check --diff playbooks/bast.yml');
  });

  test('the same changes give the same digest, whatever temporary paths Ansible used', async () => {
    plays('t1bast1', [], '/home/controller/.ansible/tmp/ansible-local-1abc/tmpx');
    const first = await puni.run(['dash', 'ops', 'converge', 't1bast1', '--test-vms'], root);
    plays('t1bast1', [], '/home/controller/.ansible/tmp/ansible-local-9xyz/tmpy');
    const second = await puni.run(['dash', 'ops', 'converge', 't1bast1', '--test-vms'], root);
    plays('t1bast1', [], 'other');
    const third = await puni.run(['dash', 'ops', 'converge', 't1bast1', '--test-vms'], root);
    expect(second.stdout).toBe(first.stdout);
    expect(third.stdout).not.toBe(first.stdout);
  });

  test('refuses to run with no collector, naming telemetry.json', async () => {
    process.env['PUNI_CONFIG_HOME'] = join(fake, 'nothing');
    const run = await puni.run(['dash', 'ops', 'converge', 't1bast1', '--test-vms'], root);
    expect(run.code).toBe(2);
    expect(run.stderr).toContain('add telemetry.json to its puni configuration');
    expect(existsSync(join(fake, 'docker.log'))).toBe(false);
  });

  test('--test-vms never names a node of the records inventory', async () => {
    const run = await puni.run(['dash', 'ops', 'converge', 'm1bast1', '--test-vms'], root);
    expect(run).toMatchObject({
      code: 2,
      stderr: 'error: no node named m1bast1; the nodes are t1bast1\n',
    });
  });

  test('refuses a node with no type, naming the field', async () => {
    const run = await puni.run(['dash', 'ops', 'converge', 'alpha'], root);
    expect(run).toMatchObject({
      code: 2,
      stderr:
        'error: the node alpha has no type in its inventory, and the type chooses its playbook; add "type" to it\n',
    });
  });

  test('--apply --yes applies to a test VM, applies again to see nothing change, and sends every span', async () => {
    plays('t1bast1', [true, false]);
    const run = await puni.run(
      ['dash', 'ops', 'converge', 't1bast1', '--test-vms', '--apply', '--yes'],
      root,
    );
    expect([run.code, run.stderr]).toEqual([0, '']);
    expect(run.stdout).toMatch(
      /^run state: .*\/puni\/converge-runs\/t1bast1-[0-9TZ-]+\.sqlite\nt1bast1: applied, and a second apply changed nothing\n$/u,
    );
    expect(spanNames()).toEqual([
      'converge prepare',
      'converge preview',
      'converge approve',
      'converge apply',
      'converge verify',
      'converge t1bast1',
    ]);
    const log = readFileSync(join(fake, 'docker.log'), 'utf8');
    expect(log.match(/--env TRACEPARENT=00-[0-9a-f]{32}-[0-9a-f]{16}-01/gu)).toHaveLength(4);
  });

  test('--yes does not approve for a caller that is not a person, and says where the run waits', async () => {
    plays('t1bast1', [true, false]);
    const kind = process.env['PUNI_ACTOR_KIND'];
    process.env['PUNI_ACTOR_KIND'] = 'agent';
    try {
      const run = await puni.run(
        ['dash', 'ops', 'converge', 't1bast1', '--test-vms', '--apply', '--yes'],
        root,
      );
      expect([run.code, run.stderr]).toEqual([0, '']);
      expect(run.stdout).toContain(
        "--yes did not approve it: approve is a person's task, and the caller is not a person (agent)\n",
      );
      expect(run.stdout).toMatch(/^run state: .*\.sqlite\n/u);
    } finally {
      process.env['PUNI_ACTOR_KIND'] = kind;
    }
    expect(existsSync(join(fake, 'applies'))).toBe(false);
  });

  test('--yes never approves a node that is not a test machine, and its apply is refused once a person approves', async () => {
    plays('m1bast1', [true, false]);
    const state = join(fake, 'records-run.sqlite');
    const started = await puni.run(
      ['dash', 'ops', 'converge', 'm1bast1', '--apply', '--yes', '--state', state],
      root,
    );
    expect([started.code, started.stderr]).toEqual([0, '']);
    expect(started.stdout).toContain(
      '--yes did not approve it: m1bast1 is not a test machine, so a person approves it\n',
    );
    const refused = await approve(state, started.stdout);
    expect(refused.stdout).toContain('m1bast1 is not a test machine');
    const resumed = await puni.run(['workflow', 'next', '--state', state], root);
    expect(resumed.stdout).toContain('m1bast1 is not a test machine');
    expect(existsSync(join(fake, 'applies'))).toBe(false);
  });

  test('a run started with puni workflow run refuses to apply to a node that is not a test machine', async () => {
    plays('m1bast1', [true, false]);
    const state = join(fake, 'direct.sqlite');
    const started = await puni.run(
      ['workflow', 'run', 'converge', '--state', state, '--input', 'node=m1bast1'],
      root,
    );
    expect(started.code).toBe(0);
    const refused = await approve(state, started.stdout);
    expect(refused.stdout).toContain('m1bast1 is not a test machine');
    expect(existsSync(join(fake, 'applies'))).toBe(false);
  });

  test('refuses to apply to a test VM whose alias points at a public address', async () => {
    plays('t1bast1', [true, false]);
    writeFileSync(join(fake, 'address'), '203.0.113.7');
    const run = await puni.run(
      ['dash', 'ops', 'converge', 't1bast1', '--test-vms', '--apply', '--yes'],
      root,
    );
    expect(run.code).toBe(1);
    expect(run.stderr).toContain(
      'error: the run failed at apply: t1bast1 is marked test, but its SSH alias points at 203.0.113.7',
    );
    expect(existsSync(join(fake, 'applies'))).toBe(false);
  });
});
