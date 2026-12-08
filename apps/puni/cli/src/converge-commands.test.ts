import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  removeScratchDirectoriesAfterEach,
  runGit,
  writeRepositoryFile,
} from '@puni-monorepo/shared-testing';
import {
  callerIsAPerson,
  type PuniTestInProcessCli,
  openInProcessPuni,
} from './in-process.test-host';
import { makeStateRepository } from './repository.test-host';

callerIsAPerson();
const scratchDirectories = removeScratchDirectoriesAfterEach();

/**
 * A fake `docker`: it has every image and runs no container. In place of `ansible-playbook` it
 * prints the report in `$FAKE/preview.json` for a preview and `$FAKE/apply-<n>.json` for the
 * n-th apply. For each playbook run it appends to `$FAKE/runs.log` the SSH arguments, the
 * inventory and the connection settings it was given; after the first apply it swaps the host
 * key when `$FAKE/swap-key` exists. In place of `confirm` it appends its arguments to
 * `$FAKE/confirms.log` and confirms the change, or fails as confirm does when `$FAKE/unconfirmed`
 * exists.
 */
const fakeDocker = `#!/bin/sh
echo "$*" >> "$FAKE/docker.log"
case "$1" in
  image|build|ps|stop) exit 0 ;;
esac
files=""; ssh_args=""; prev=""
for arg in "$@"; do
  case "$prev:$arg" in
    --volume:*:/puni:ro) files=\${arg%%:/puni:ro} ;;
    --env:ANSIBLE_SSH_ARGS=*) ssh_args=\${arg#ANSIBLE_SSH_ARGS=} ;;
  esac
  prev=$arg
done
case "$*" in
  *--syntax-check*|*ansible-lint*) exit 0 ;;
esac
case "$*" in
  *controller/confirm*)
    echo "$*" >> "$FAKE/confirms.log"
    if [ -f "$FAKE/unconfirmed" ]; then echo 'not confirmed: a fresh login as ops failed'; exit 1; fi
    echo 'confirmed'; exit 0 ;;
esac
case "$*" in
  *--check*) mode=preview ;;
  *) mode=apply ;;
esac
printf '%s|%s|%s|%s\\n' "$mode" "$ssh_args" "$(cat "$files/inventory.yml")" "$(cat "$files/connection.json")" >> "$FAKE/runs.log"
if [ "$mode" = preview ]; then cat "$FAKE/preview.json"; exit 0; fi
n=$(( $(cat "$FAKE/applies" 2>/dev/null || echo 0) + 1 )); echo "$n" > "$FAKE/applies"
cat "$FAKE/apply-$n.json"
if [ -f "$FAKE/swap-key" ]; then echo AAAAother > "$FAKE/hostkey"; fi
`;

/**
 * A fake `ssh` that answers `ssh -G` with the user `ops`, the address in `$FAKE/address`, the
 * port 2204, and the lines in `$FAKE/ssh-extra`, if there are any.
 */
const fakeSsh = `#!/bin/sh
printf 'user ops\\nhostname %s\\nport 2204\\n' "$(cat "$FAKE/address")"
cat "$FAKE/ssh-extra" 2>/dev/null
exit 0
`;

/** A fake `ssh-keygen -F` that knows one host key, the one in `$FAKE/hostkey`. */
const fakeKeygen = `#!/bin/sh
echo "# Host found: line 1"
echo "[127.0.0.1]:2204 ssh-ed25519 $(cat "$FAKE/hostkey")"
`;

/** One span as the collector received it: its service, name, ids, parent and attributes. */
interface ReceivedSpan {
  readonly service: string;
  readonly name: string;
  readonly spanId: string;
  readonly parentSpanId?: string;
  readonly attributes: Readonly<Record<string, string>>;
}

/** Every span the local collector received, in the order it received them. */
let received: ReceivedSpan[] = [];

/** A local OTLP/HTTP collector on a free port that keeps each span it is sent in `received`. */
function serveCollector() {
  return Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: async (request) => {
      const body = (await request.json()) as {
        resourceSpans: {
          resource: { attributes: { key: string; value: { stringValue: string } }[] };
          scopeSpans: {
            spans: (Omit<ReceivedSpan, 'service' | 'attributes'> & {
              attributes: { key: string; value: { stringValue: string } }[];
            })[];
          }[];
        }[];
      };
      for (const { resource, scopeSpans } of body.resourceSpans) {
        const service = resource.attributes.find(({ key }) => key === 'service.name');
        for (const span of scopeSpans.flatMap(({ spans }) => spans)) {
          received.push({
            service: service?.value.stringValue ?? '',
            name: span.name,
            spanId: span.spanId,
            ...(span.parentSpanId === undefined ? {} : { parentSpanId: span.parentSpanId }),
            attributes: Object.fromEntries(
              span.attributes.map(({ key, value }) => [key, value.stringValue]),
            ),
          });
        }
      }
      return new Response('{}');
    },
  });
}

/** Ansible's JSON report for `node`, one task changing or not, writing `after`. */
function report(node: string, changed: boolean, after = 'new'): string {
  return JSON.stringify({
    plays: [
      {
        tasks: [
          {
            task: { name: 'base : Write the config' },
            hosts: {
              [node]: {
                changed,
                invocation: { module_args: { dest: '/etc/puni/config' } },
                diff: { before: 'old', after },
              },
            },
          },
        ],
      },
    ],
    stats: { [node]: { changed: changed ? 1 : 0, failures: 0 } },
  });
}

let puni: PuniTestInProcessCli;
let root: string;
let fake: string;
let collector: ReturnType<typeof serveCollector>;
const saved: Record<string, string | undefined> = {};
const variables = ['PATH', 'FAKE', 'PUNI_CONFIG_HOME', 'XDG_CACHE_HOME'];

beforeAll(() => {
  puni = openInProcessPuni();
  collector = serveCollector();
});
afterAll(async () => {
  await puni.close();
  await collector.stop();
});

/** Commits every change of the state repository. */
const commit = () => {
  runGit(root, ['add', '-A']);
  runGit(root, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'state']);
};

/**
 * A state repository holding a committed `infra/ansible`; its records beside it, with two nodes
 * that are not test machines (`m1bast1`, and `alpha` with no type); a test VMs' inventory naming
 * `t1bast1`; a host configuration naming the local collector, which has received nothing yet;
 * and the fakes first on the `PATH`.
 */
beforeEach(() => {
  received = [];
  for (const name of variables) saved[name] = process.env[name];
  root = makeStateRepository(scratchDirectories);
  writeRepositoryFile(root, 'infra/ansible/controller/Containerfile', 'FROM scratch\n');
  writeRepositoryFile(root, 'infra/ansible/playbooks/bast.yml', '- hosts: bast\n');
  commit();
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
    JSON.stringify({ endpoint: `http://127.0.0.1:${String(collector.port)}` }),
  );
  mkdirSync(join(fake, 'bin'));
  for (const [name, script] of [
    ['docker', fakeDocker],
    ['ssh', fakeSsh],
    ['ssh-keygen', fakeKeygen],
  ] as const) {
    writeFileSync(join(fake, 'bin', name), script);
    chmodSync(join(fake, 'bin', name), 0o755);
  }
  writeFileSync(join(fake, 'address'), '127.0.0.1');
  writeFileSync(join(fake, 'hostkey'), 'AAAAfirst');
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

/** Each playbook run the fake docker saw: its mode, SSH arguments, inventory and connection. */
function runs() {
  const path = join(fake, 'runs.log');
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .trim()
    .split('\n')
    .map((line) => {
      const [mode, sshArgs, inventory, connection] = line.split('|');
      return {
        mode,
        sshArgs,
        inventory: JSON.parse(inventory ?? '') as unknown,
        connection: JSON.parse(connection ?? '') as unknown,
      };
    });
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

const converge = (...args: string[]) => puni.run(['dash', 'ops', 'converge', ...args], root);
const applyVm = () => converge('t1bast1', '--test-vms', '--apply', '--yes');

describe('[p20] puni dash ops converge, over the real composition with a fake docker', () => {
  test('previews a test VM: the tasks that would change, their digest, and where the output is', async () => {
    plays('t1bast1', []);
    const run = await converge('t1bast1', '--test-vms');
    expect([run.code, run.stderr]).toEqual([0, '']);
    expect(run.stdout).toMatch(
      /^t1bast1 would change 1 tasks:\n {2}base : Write the config\ndigest: [0-9a-f]{64}\nAnsible's whole output: .*\/puni\/converge-runs\/logs\/t1bast1-[0-9TZ-]+-preview\.log\n$/u,
    );
    const log = readFileSync(join(fake, 'docker.log'), 'utf8');
    expect(log).toContain('--name puni-converge-t1bast1 --network host');
    expect(log).toContain('--env PUNI_ANSIBLE_TRACING=true');
    expect(log).toContain(
      `--env OTEL_EXPORTER_OTLP_ENDPOINT=http://127.0.0.1:${String(collector.port)}`,
    );
    expect(log).toContain('--check --diff playbooks/bast.yml');
  });

  test('the same changes give the same digest; other content gives another', async () => {
    plays('t1bast1', [], '/tmp/tmp-a');
    const first = await converge('t1bast1', '--test-vms');
    plays('t1bast1', [], '/tmp/tmp-a');
    const second = await converge('t1bast1', '--test-vms');
    plays('t1bast1', [], '/tmp/tmp-b');
    const third = await converge('t1bast1', '--test-vms');
    const digest = (said: string) => /digest: (\S+)/u.exec(said)?.[1];
    expect(digest(second.stdout)).toBe(digest(first.stdout));
    expect(digest(third.stdout)).not.toBe(digest(first.stdout));
  });

  test('refuses to run with no collector, naming telemetry.json', async () => {
    process.env['PUNI_CONFIG_HOME'] = join(fake, 'nothing');
    const run = await converge('t1bast1', '--test-vms');
    expect(run.code).toBe(2);
    expect(run.stderr).toContain('add telemetry.json to its puni configuration');
    expect(existsSync(join(fake, 'docker.log'))).toBe(false);
  });

  test('--test-vms never names a node of the records inventory', async () => {
    expect(await converge('m1bast1', '--test-vms')).toMatchObject({
      code: 2,
      stderr: 'error: no node named m1bast1; the nodes are t1bast1\n',
    });
  });

  test('refuses a node with no type, naming the field', async () => {
    expect(await converge('alpha')).toMatchObject({
      code: 2,
      stderr:
        'error: the node alpha has no type in its inventory, and the type chooses its playbook; add "type" to it\n',
    });
  });

  test('refuses playbooks with changes not committed, naming infra/ansible', async () => {
    writeRepositoryFile(root, 'infra/ansible/playbooks/bast.yml', '- hosts: bast\n  roles: [x]\n');
    const run = await converge('t1bast1', '--test-vms');
    expect(run.code).toBe(2);
    expect(run.stderr).toContain('infra/ansible in ');
    expect(run.stderr).toContain('has changes that are not committed');
    expect(existsSync(join(fake, 'runs.log'))).toBe(false);
  });

  test('refuses a committed playbook that runs something off the node, naming the file and line', async () => {
    writeRepositoryFile(
      root,
      'infra/ansible/playbooks/bast.yml',
      '- hosts: bast\n  tasks:\n    - ansible.builtin.command: id\n      delegate_to: localhost\n',
    );
    commit();
    const run = await converge('t1bast1', '--test-vms');
    expect(run.code).toBe(2);
    expect(run.stderr).toContain(
      'infra/ansible/playbooks/bast.yml:4: delegate_to runs a task on another host',
    );
    expect(existsSync(join(fake, 'runs.log'))).toBe(false);
  });

  test.each([
    ['{"ansible_host": "elsewhere"}', 'ansible_host is an Ansible setting, which puni sets itself'],
    [
      '{"keys": ["{{ lookup(\'pipe\', \'id\') }}"]}',
      'keys[0] holds a template ({{ or {%), which would run on the controller',
    ],
  ])('refuses the vars file %s, even for a preview', async (text, why) => {
    const vars = join(fake, 'vars.json');
    writeFileSync(vars, text);
    const run = await converge('t1bast1', '--test-vms', '--vars', vars);
    expect(run).toMatchObject({
      code: 2,
      stderr: `error: the vars file ${vars} may not be used: ${why}\n`,
    });
    expect(existsSync(join(fake, 'runs.log'))).toBe(false);
  });

  test('--apply --yes reaches a test VM at its checked address, in its previews and applies alike, and sends every span', async () => {
    plays('t1bast1', [true, false]);
    const run = await applyVm();
    expect([run.code, run.stderr]).toEqual([0, '']);
    expect(run.stdout).toMatch(
      /^run state: .*\/puni\/converge-runs\/t1bast1-[0-9TZ-]+\.sqlite\nt1bast1: applied, and a second apply changed nothing\n$/u,
    );
    const steps = ['prepare', 'preview', 'approve', 'apply', 'verify', 'check'];
    const own = received.filter(({ service }) => service === 'puni-converge');
    const engine = received.filter(({ service }) => service === 'puni');
    const nameOf = (spanId?: string) => received.find((span) => span.spanId === spanId)?.name;
    expect(own.map(({ name, parentSpanId }) => [name, nameOf(parentSpanId)])).toEqual(
      steps.map((step) => [`converge ${step}`, `${step} #1`]),
    );
    const roots = engine.filter(({ parentSpanId }) => parentSpanId === undefined);
    expect(roots.map(({ name, attributes }) => [name, attributes['puni.run.outcome']])).toEqual([
      [`converge ${roots[0]?.attributes['puni.run.id'] ?? ''}`, 'done'],
    ]);
    expect(received.filter(({ parentSpanId }) => nameOf(parentSpanId) === undefined)).toEqual(
      roots,
    );
    const vms = join(fake, 'cache', 'puni', 'test-vms');
    const checked = {
      mode: 'apply',
      sshArgs: `-F /dev/null -o ProxyJump=none -o ProxyCommand=none -o StrictHostKeyChecking=yes -o Port=2204 -o UserKnownHostsFile=${vms}/known_hosts -o IdentitiesOnly=yes -i ${vms}/id_ed25519 -o ControlMaster=auto -o ControlPersist=60s`,
      inventory: {
        all: {
          children: {
            bast: { hosts: { t1bast1: { puni_node_type: 'bast', ansible_host: '127.0.0.1' } } },
          },
        },
      },
      connection: { ansible_host: '127.0.0.1', ansible_user: 'ops' },
    };
    const ids = runs().map(({ connection }) => {
      const id = (connection as Record<string, unknown>)['guard_change_id'];
      return typeof id === 'string' ? id : '';
    });
    expect(ids.map((id) => /^t1bast1-[0-9A-Za-z-]+$/u.test(id))).toEqual([
      false,
      false,
      true,
      true,
    ]);
    const withId = (id: string | undefined) => ({
      ...checked,
      connection: { ...checked.connection, guard_change_id: id },
    });
    expect(runs()).toEqual([
      { ...checked, mode: 'preview' },
      { ...checked, mode: 'preview' },
      withId(ids[2]),
      withId(ids[3]),
    ]);
    const confirms = readFileSync(join(fake, 'confirms.log'), 'utf8').trim().split('\n');
    expect(confirms).toHaveLength(2);
    for (const confirm of confirms) {
      expect(confirm).toContain(`--env PUNI_SSH_ARGS=${checked.sshArgs}`);
      expect(confirm).toMatch(/ controller\/confirm 127\.0\.0\.1 ops t1bast1-\S+$/u);
    }
    const log = readFileSync(join(fake, 'docker.log'), 'utf8');
    expect(log).not.toContain('/home/controller/.ssh');
    expect(log.match(/--env TRACEPARENT=00-[0-9a-f]{32}-[0-9a-f]{16}-01/gu)).toHaveLength(4);
  });

  test.each([
    ['proxyjump gate\n', 'the SSH alias t1bast1 goes through the jump host gate'],
    ['proxycommand nc %h %p\n', 'the SSH alias t1bast1 connects through a proxy command'],
  ])('refuses a test VM reached through %j, in its preview and at apply', async (extra, why) => {
    plays('t1bast1', [true, false]);
    writeFileSync(join(fake, 'ssh-extra'), extra);
    const previewed = await converge('t1bast1', '--test-vms');
    expect(previewed).toMatchObject({ code: 2, stderr: `error: ${why}\n` });
    rmSync(join(fake, 'ssh-extra'));
    const state = join(fake, 'run.sqlite');
    const started = await converge('t1bast1', '--test-vms', '--apply', '--state', state);
    expect(started.code).toBe(0);
    writeFileSync(join(fake, 'ssh-extra'), extra);
    const refused = await approve(state, started.stdout);
    expect(refused.stdout).toContain(why);
    expect(refused.stdout).toContain('"task":"apply"');
    expect(existsSync(join(fake, 'applies'))).toBe(false);
  });

  test('refuses to apply to a test VM whose alias points at an address that is not loopback', async () => {
    plays('t1bast1', [true, false]);
    writeFileSync(join(fake, 'address'), '192.0.2.7');
    const run = await applyVm();
    expect(run.code).toBe(1);
    expect(run.stderr).toContain(
      'the SSH alias t1bast1 points at 192.0.2.7, which is not a loopback address; in this build changes are applied only to test VMs',
    );
    expect(existsSync(join(fake, 'applies'))).toBe(false);
  });

  test('fails the apply when its change to SSH or the firewall is not confirmed, saying why', async () => {
    plays('t1bast1', [true, false]);
    writeFileSync(join(fake, 'unconfirmed'), '');
    const run = await applyVm();
    expect(run.code).toBe(1);
    expect(run.stderr).toContain(
      'the change to SSH or the firewall was not kept: not confirmed: a fresh login as ops failed',
    );
    expect(readFileSync(join(fake, 'applies'), 'utf8').trim()).toBe('1');
  });

  test('refuses the second apply when the machine changed after the first', async () => {
    plays('t1bast1', [true, false]);
    writeFileSync(join(fake, 'swap-key'), '');
    const run = await applyVm();
    expect(run.code).toBe(1);
    expect(run.stderr).toContain(
      'error: the run failed at verify: t1bast1 is not the machine the apply changed',
    );
    expect(readFileSync(join(fake, 'applies'), 'utf8').trim()).toBe('1');
  });

  test('--yes does not approve for a caller that is not a person, and says where the run waits', async () => {
    plays('t1bast1', [true, false]);
    const kind = process.env['PUNI_ACTOR_KIND'];
    process.env['PUNI_ACTOR_KIND'] = 'agent';
    try {
      const run = await applyVm();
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
    const started = await converge('m1bast1', '--apply', '--yes', '--state', state);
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
});
