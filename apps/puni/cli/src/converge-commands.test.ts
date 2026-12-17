import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';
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
import { everyTestPasses } from '@puni-monorepo/dash-ops';
import { readRecordBody, readRecordData, recordDataSchemas } from '@puni-monorepo/shared-records';

callerIsAPerson();
const scratchDirectories = removeScratchDirectoriesAfterEach();

/**
 * A fake `docker`: it has every image and runs no container. `docker image` and `docker ps` each
 * first run and then remove `$FAKE/on-image` or `$FAKE/on-ps`, if there is one, as a live play does
 * `$FAKE/on-apply`. In place of `ansible-playbook` it prints the report
 * in `$FAKE/preview.json` for a play in check mode (`$FAKE/after.json` once something was
 * applied) and `$FAKE/apply-<n>.json` for the n-th live play. For each play it appends its mode,
 * inventory and connection settings to `$FAKE/runs.log`, and keeps the n-th play's SSH
 * configuration and known hosts as `$FAKE/ssh_config-<n>` and `$FAKE/known_hosts-<n>`. In place
 * of `confirm` it appends its arguments to `$FAKE/confirms.log` and confirms the change, or fails
 * as confirm does when `$FAKE/unconfirmed` exists; `confirm --revert` says it reverted.
 */
const fakeDocker = `#!/bin/sh
echo "$*" >> "$FAKE/docker.log"
case "$1" in
  image|ps) if [ -f "$FAKE/on-$1" ]; then sh "$FAKE/on-$1"; rm -f "$FAKE/on-$1"; fi; exit 0 ;;
  build|stop) exit 0 ;;
esac
files=""; prev=""
for arg in "$@"; do
  case "$prev:$arg" in
    --volume:*:/puni:ro) files=\${arg%%:/puni:ro} ;;
  esac
  prev=$arg
done
case "$*" in
  *--syntax-check*|*ansible-lint*) exit 0 ;;
esac
case "$*" in
  *controller/confirm*)
    echo "$*" >> "$FAKE/confirms.log"
    case "$*" in *--revert*) echo 'reverted c1: the node put back what the play changed'; exit 0 ;; esac
    if [ -f "$FAKE/unconfirmed" ]; then echo 'not confirmed: a fresh login as root failed'; exit 1; fi
    echo 'confirmed'; exit 0 ;;
esac
case "$*" in
  *--check*) mode=check ;;
  *) mode=apply ;;
esac
if [ "$mode" = apply ] && [ -f "$FAKE/on-apply" ]; then sh "$FAKE/on-apply"; rm -f "$FAKE/on-apply"; fi
n=$(( $(cat "$FAKE/runs.log" 2>/dev/null | wc -l) + 1 ))
cp "$files/ssh_config" "$FAKE/ssh_config-$n"
cp "$files/known_hosts" "$FAKE/known_hosts-$n"
printf '%s|%s|%s\\n' "$mode" "$(cat "$files/inventory.yml")" "$(cat "$files/connection.json")" >> "$FAKE/runs.log"
if [ "$mode" = check ]; then
  if [ -f "$FAKE/applies" ] && [ -f "$FAKE/after.json" ]; then cat "$FAKE/after.json"; else cat "$FAKE/preview.json"; fi
  exit 0
fi
a=$(( $(cat "$FAKE/applies" 2>/dev/null || echo 0) + 1 )); echo "$a" > "$FAKE/applies"
cat "$FAKE/apply-$a.json"
`;

/**
 * A fake `ssh` that answers `ssh -G` with the user `ops`, the address in `$FAKE/address`, the
 * port 2204, the known hosts file `$FAKE/known_hosts`, and the lines in `$FAKE/ssh-extra`, if
 * there are any.
 */
const fakeSsh = `#!/bin/sh
printf 'user ops\\nhostname %s\\nport 2204\\nuserknownhostsfile %s\\n' "$(cat "$FAKE/address")" "$FAKE/known_hosts"
cat "$FAKE/ssh-extra" 2>/dev/null
exit 0
`;

/** A fake `ssh-keygen -F` that knows one host key, the one in `$FAKE/hostkey`, if it exists. */
const fakeKeygen = `#!/bin/sh
[ -f "$FAKE/hostkey" ] || exit 1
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
/** A passing `puni dash ops vm test TYPE` stamp at the committed tree, as a real apply needs. */
function stampTest(type: string, passed = true, scope = 'full') {
  const tree = Bun.spawnSync(['git', '-C', root, 'rev-parse', 'HEAD:infra/ansible'])
    .stdout.toString()
    .trim();
  const directory = join(fake, 'cache', 'puni', 'infra-tests');
  mkdirSync(directory, { recursive: true });
  const steps = everyTestPasses.map((step) => ({
    step,
    verdict: passed ? 'passed' : 'failed',
  }));
  writeFileSync(
    join(directory, `${type}.json`),
    JSON.stringify({
      type,
      scope,
      tree,
      commit: 'c',
      at: '2026-12-09T00:00:00.000Z',
      passed,
      steps,
    }),
  );
}

const variables = ['PATH', 'FAKE', 'PUNI_CONFIG_HOME', 'XDG_CACHE_HOME', 'SSH_AUTH_SOCK'];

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

/** The records beside the state repository. */
const recordsOf = () => join(dirname(root), 'demo-records');

/**
 * A state repository holding a committed `infra/ansible`; its records beside it, committed and
 * pushed to an origin, with real nodes: `m1bast1` not managed, `m2bast1` and `m1agentproxy1`
 * managed, and `alpha` with no type; no SSH agent socket; a test VMs' inventory naming `t1bast1`; a host configuration
 * naming the local collector, which has received nothing yet; and the fakes first on the `PATH`.
 */
beforeEach(() => {
  received = [];
  for (const name of variables) saved[name] = process.env[name];
  root = makeStateRepository(scratchDirectories);
  writeRepositoryFile(root, 'infra/ansible/controller/Containerfile', 'FROM scratch\n');
  writeRepositoryFile(root, 'infra/ansible/controller/confirm.ts', 'void 0;\n');
  writeRepositoryFile(root, 'infra/ansible/playbooks/bast.yml', '- hosts: bast\n');
  writeRepositoryFile(root, 'infra/ansible/playbooks/agentproxy.yml', '- hosts: agentproxy\n');
  commit();
  const records = join(dirname(root), 'demo-records');
  writeRepositoryFile(records, 'AGENTS.md', '---\npuni-doc-type: agents\n---\n# demo-records\n');
  writeRepositoryFile(records, '.gitignore', 'dash/runs/\n');
  writeRepositoryFile(
    records,
    'dash/ops/nodes.json',
    JSON.stringify({
      nodes: [
        { name: 'm1bast1', ssh: 'm1bast1', roles: [], type: 'bast' },
        {
          name: 'm2bast1',
          ssh: 'm2bast1',
          roles: [],
          type: 'bast',
          puniManagedFrom: '2026-12-01T00:00:00Z',
        },
        {
          name: 'm1agentproxy1',
          ssh: 'm1agentproxy1',
          roles: [],
          type: 'agentproxy',
          puniManagedFrom: '2026-12-01T00:00:00Z',
        },
        { name: 'alpha', ssh: 'alpha', roles: [] },
      ],
    }),
  );
  runGit(records, ['init', '-q']);
  runGit(records, ['config', 'user.name', 'fixture']);
  runGit(records, ['config', 'user.email', 'fixture@example.invalid']);
  runGit(records, ['add', '-A']);
  runGit(records, ['commit', '-qm', 'records']);
  const origin = join(dirname(root), 'records-origin.git');
  runGit(dirname(root), ['init', '-q', '--bare', origin]);
  runGit(records, ['remote', 'add', 'origin', origin]);
  runGit(records, ['push', '-q', '-u', 'origin', 'HEAD']);
  fake = scratchDirectories.createDirectory('puni-converge-fake-');
  writeFileSync(join(fake, 'known_hosts'), '');
  const cache = join(fake, 'cache');
  mkdirSync(join(cache, 'puni', 'test-vms'), { recursive: true });
  writeFileSync(
    join(cache, 'puni', 'test-vms', 'nodes.json'),
    JSON.stringify({
      nodes: [{ name: 't1bast1', ssh: 't1bast1', roles: [], type: 'bast', test: true }],
    }),
  );
  writeFileSync(join(cache, 'puni', 'test-vms', 'ssh_config'), '');
  writeFileSync(join(cache, 'puni', 'test-vms', 'known_hosts'), '');
  writeFileSync(join(cache, 'puni', 'test-vms', 'jump_ed25519'), '');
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
  Reflect.deleteProperty(process.env, 'SSH_AUTH_SOCK');
  for (const type of ['bast', 'agentproxy']) stampTest(type);
});
afterEach(() => {
  for (const name of variables) {
    const value = saved[name];
    if (value === undefined) Reflect.deleteProperty(process.env, name);
    else process.env[name] = value;
  }
});

/** Sets what the fake Ansible reports for `node`: a preview, each apply, and a clean check after. */
function plays(node: string, applies: readonly boolean[], after = 'new') {
  writeFileSync(join(fake, 'preview.json'), report(node, true, after));
  writeFileSync(join(fake, 'after.json'), report(node, false));
  for (const [index, changed] of applies.entries()) {
    writeFileSync(join(fake, `apply-${String(index + 1)}.json`), report(node, changed));
  }
}

/** Each playbook run the fake docker saw: its mode, inventory, connection and change id. */
function playsSeen() {
  const path = join(fake, 'runs.log');
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8')
    .trim()
    .split('\n')
    .map((line) => {
      const [mode, inventory, connection] = line.split('|');
      const { guard_change_id: changeId, ...rest } = JSON.parse(connection ?? '') as Record<
        string,
        unknown
      >;
      return {
        mode,
        inventory: JSON.parse(inventory ?? '') as unknown,
        connection: rest,
        changeId: typeof changeId === 'string' ? changeId : '',
      };
    });
}

/** Each playbook run the fake docker saw: its mode, inventory and connection. */
const runs = () =>
  playsSeen().map(({ mode, inventory, connection }) => ({ mode, inventory, connection }));

/** The arguments of each confirm the fake docker ran, one line each. */
const confirms = () => {
  const path = join(fake, 'confirms.log');
  return existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n') : [];
};

/** The SSH configuration and known hosts of the n-th play, counted from 1. */
const sshOf = (n: number) => ({
  config: readFileSync(join(fake, `ssh_config-${String(n)}`), 'utf8'),
  knownHosts: readFileSync(join(fake, `known_hosts-${String(n)}`), 'utf8'),
});

/** The lines of the docker log that started a play, not a syntax check or lint. */
const playLines = () =>
  readFileSync(join(fake, 'docker.log'), 'utf8')
    .split('\n')
    .filter((line) => line.includes('ansible-playbook') && line.includes('connection.json'));

/** A listening socket at `path`, as ssh-agent makes one. */
const listenAt = (path: string) => Bun.listen({ unix: path, socket: { drain: () => undefined } });

const shared = '-F /puni/ssh_config -C -o ControlMaster=auto -o ControlPersist=60s';
const unshared = '-F /puni/ssh_config -o ControlMaster=no -o ControlPath=none';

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

const converge = (...args: string[]) =>
  puni.run(['dash', 'ops', 'node', 'converge', ...args], root);
const applyVm = () => converge('t1bast1', '--test-vms', '--apply', '--yes');

describe('[p10] the converge log', () => {
  test("a credential in Ansible's output is stored as [redacted]", async () => {
    const githubToken = `${['gh', 'p_'].join('')}${'a1B2'.repeat(9)}`;
    plays('t1bast1', [], `new ${githubToken}`);
    const run = await converge('t1bast1', '--test-vms');
    expect([run.code, run.stderr]).toEqual([0, '']);
    const path = /Ansible's whole output: (\S+)/u.exec(run.stdout)?.[1] ?? '';
    const log = readFileSync(path, 'utf8');
    expect(log).not.toContain(githubToken);
    expect(log).toContain('new [redacted]');
  });
});

describe('[p20] puni dash ops node converge, over the real composition with a fake docker', () => {
  test('previews a test VM: the tasks that would change, their digest, and where the output is', async () => {
    plays('t1bast1', []);
    const origin = join(dirname(root), 'records-origin.git');
    const recordsTip = () => {
      const head = Bun.spawnSync(['git', '--git-dir', origin, 'rev-parse', 'HEAD']);
      expect(head.exitCode).toBe(0);
      return head.stdout.toString().trim();
    };
    const before = recordsTip();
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
    expect(existsSync(join(recordsOf(), 'dash/runs'))).toBe(false);
    expect(recordsTip()).toBe(before);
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

  test("refuses a vars file that sets a role's constant, which would outrank it, even for a preview", async () => {
    writeRepositoryFile(
      root,
      'infra/ansible/roles/base/vars/main.yml',
      '---\nbase_sshd_settings:\n  PermitRootLogin: prohibit-password\n',
    );
    commit();
    const vars = join(fake, 'vars.json');
    writeFileSync(vars, '{"base_sshd_settings": {"AllowUsers": "root"}}');
    const run = await converge('t1bast1', '--test-vms', '--vars', vars);
    expect(run).toMatchObject({
      code: 2,
      stderr: `error: the vars file ${vars} may not be used: base_sshd_settings is a role's constant, fixed in its vars/main.yml\n`,
    });
    expect(existsSync(join(fake, 'runs.log'))).toBe(false);
  });

  test('--apply --yes reaches a test VM at its checked address, in its previews and applies alike, and sends every span', async () => {
    plays('t1bast1', [true, false]);
    const run = await applyVm();
    expect([run.code, run.stderr]).toEqual([0, '']);
    expect(run.stdout).toMatch(
      /^run state: .*\/demo-records\/dash\/runs\/[0-9-]+-converge-[a-f0-9-]+\/state\.sqlite\nt1bast1: applied, and a second apply changed nothing\npublished receipt: bur\/assessments\/.*\.md\n$/u,
    );
    const state = /^run state: (.+)$/mu.exec(run.stdout)?.[1] ?? '';
    expect(statSync(dirname(state)).mode & 0o777).toBe(0o700);
    runGit(recordsOf(), ['check-ignore', '-q', '--', state]);
    const receipt = /^published receipt: (.+)$/mu.exec(run.stdout)?.[1] ?? '';
    const origin = join(dirname(root), 'records-origin.git');
    const remote = Bun.spawnSync(['git', '--git-dir', origin, 'show', `HEAD:${receipt}`]);
    expect(remote.exitCode).toBe(0);
    const record = remote.stdout.toString();
    expect(
      readRecordData('assessment', readRecordBody(record) ?? '', recordDataSchemas),
    ).toMatchObject({
      kind: 'document',
      document: { schema: 'puni.assessment/5', verificationChangedTasks: 0 },
    });
    expect(record).toContain('"verificationChangedTasks": 0');
    expect(record).not.toContain('127.0.0.1');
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
    const reached = {
      inventory: {
        all: {
          children: {
            bast: {
              hosts: {
                t1bast1: {
                  puni_node_type: 'bast',
                  puni_test_machine: true,
                  ansible_host: 't1bast1',
                },
              },
            },
          },
        },
      },
      connection: { ansible_host: 't1bast1', ansible_user: 'ops', ansible_ssh_args: shared },
    };
    expect(runs()).toEqual([
      { ...reached, mode: 'check' },
      { ...reached, mode: 'check' },
      { ...reached, mode: 'apply' },
      { ...reached, mode: 'apply' },
    ]);
    for (const n of [1, 2, 3, 4]) {
      expect(sshOf(n).knownHosts).toBe('puni-pinned ssh-ed25519 AAAAfirst\n');
      expect(sshOf(n).config).toContain(
        `Host t1bast1\n  HostName 127.0.0.1\n  Port 2204\n  User ops\n  ProxyJump none\n  ProxyCommand none\n`,
      );
      expect(sshOf(n).config).toContain(`  IdentityFile ${vms}/id_ed25519\n  IdentitiesOnly yes\n`);
    }
    const ids = playsSeen().map(({ changeId }) => changeId);
    expect(ids.map((id) => /^t1bast1-[0-9A-Za-z-]+$/u.test(id))).toEqual([
      false,
      false,
      true,
      true,
    ]);
    expect(confirms()).toHaveLength(2);
    confirms().forEach((line, index) => {
      expect(line).toContain('--env PUNI_SSH_ARGS=-F /puni/ssh_config');
      expect(line).toContain('--env PUNI_LOGIN_HOST=t1bast1.puni-login');
      expect(line).toContain(
        `--env PUNI_KEYS=${vms} --env PUNI_JUMP_KNOWN_HOSTS=${vms}/jump_known_hosts`,
      );
      expect(line.endsWith(` bun controller/confirm.ts t1bast1 ${ids[index + 2] ?? ''}`)).toBe(
        true,
      );
    });
    const log = readFileSync(join(fake, 'docker.log'), 'utf8');
    expect(log).not.toContain('/home/controller/.ssh');
    expect(log.match(/--env TRACEPARENT=00-[0-9a-f]{32}-[0-9a-f]{16}-01/gu)).toHaveLength(4);
  });

  test('refuses to create a default apply journal outside the ignored run area', async () => {
    writeFileSync(join(recordsOf(), '.gitignore'), '');
    const run = await applyVm();
    expect(run.code).toBe(2);
    expect(run.stderr).toContain('dash/runs is not ignored by the records checkout');
    expect(runs()).toEqual([]);
  });

  test('publishes a verified earlier result once without running a playbook', async () => {
    const commit = Bun.spawnSync(['git', '-C', root, 'rev-parse', 'HEAD']).stdout.toString().trim();
    const digest = 'a'.repeat(64);
    const answerPath = join(fake, 'earlier.json');
    const runId = '00000000-0000-4000-8000-000000000002';
    const outputs = {
      commit,
      previewedAt: '2026-12-12T12:00:00Z',
      previewed: { digest, isTestMachine: true },
      approved: digest,
      applied: { changed: ['raw task output'], target: { address: '192.0.2.2' } },
      verified: { changed: [], recapChanged: 0 },
    };
    const publish = (state: string) =>
      puni.run(
        [
          'workflow',
          'run',
          'converge',
          '--state',
          join(fake, state),
          '--input',
          `answer=${answerPath}`,
          '--input',
          'node=t1bast1',
          '--input',
          'inventory=test-vms',
        ],
        root,
      );
    writeFileSync(
      answerPath,
      JSON.stringify({
        status: 'done',
        runId,
        outputs: { ...outputs, verified: { changed: ['still changed'], recapChanged: 1 } },
      }),
    );
    expect((await publish('unverified.sqlite')).code).toBe(1);
    writeFileSync(
      answerPath,
      JSON.stringify({
        status: 'done',
        runId,
        outputs: { ...outputs, previewedAt: 'Sat, 12 Dec 2026 12:00:00 GMT (private run note)' },
      }),
    );
    expect((await publish('invalid-time.sqlite')).code).toBe(1);
    writeFileSync(
      answerPath,
      JSON.stringify({
        status: 'done',
        runId,
        outputs: { ...outputs, previewedAt: '2026-02-31T12:00:00Z' },
      }),
    );
    expect((await publish('impossible-date.sqlite')).code).toBe(1);
    writeFileSync(
      answerPath,
      JSON.stringify({
        status: 'done',
        runId,
        outputs: { ...outputs, previewed: { digest, isTestMachine: false } },
      }),
    );
    const mismatchedInventory = await publish('wrong-inventory.sqlite');
    expect(mismatchedInventory.code).toBe(1);
    expect(mismatchedInventory.stdout).toContain('cannot file a test VM receipt');
    writeFileSync(answerPath, JSON.stringify({ status: 'done', runId, outputs }));
    const first = await publish('recovery.sqlite');
    expect(first.code).toBe(0);
    const receipt = (JSON.parse(first.stdout) as { outputs: { filed: { path: string } } }).outputs
      .filed.path;
    const second = await publish('again.sqlite');
    expect(second.code).toBe(0);
    expect(JSON.parse(second.stdout)).toMatchObject({ outputs: { filed: { path: receipt } } });
    expect(runs()).toEqual([]);
    const origin = join(dirname(root), 'records-origin.git');
    const record = Bun.spawnSync([
      'git',
      '--git-dir',
      origin,
      'show',
      `HEAD:${receipt}`,
    ]).stdout.toString();
    expect(record).toContain(runId);
    expect(record).toContain(commit);
    expect(record).not.toContain('192.0.2.2');
    expect(record).not.toContain('raw task output');
    const files = Bun.spawnSync([
      'git',
      '--git-dir',
      origin,
      'ls-tree',
      '-r',
      '--name-only',
      'HEAD',
    ]).stdout.toString();
    expect(files.split('\n').filter((path) => path.startsWith('bur/assessments/'))).toEqual([
      receipt,
    ]);

    const previousFormat = record
      .replace('json puni-data', 'json')
      .replace('puni.assessment/5', 'puni.convergence/1');
    writeFileSync(join(recordsOf(), receipt), previousFormat);
    runGit(recordsOf(), ['commit', '-qm', 'Keep an earlier receipt format', '--', receipt]);
    runGit(recordsOf(), ['push', '-q']);
    const recovered = await publish('earlier-format.sqlite');
    expect(recovered.code).toBe(0);
    expect(JSON.parse(recovered.stdout)).toMatchObject({ outputs: { filed: { path: receipt } } });
    expect(runs()).toEqual([]);
  });

  test('fails the apply when its change to SSH or the firewall is not confirmed, saying why', async () => {
    plays('t1bast1', [true, false]);
    writeFileSync(join(fake, 'unconfirmed'), '');
    const run = await applyVm();
    expect(run.code).not.toBe(0);
    expect(run.stdout + run.stderr).toContain(
      'the change to SSH or the firewall was not kept: not confirmed: a fresh login as root failed',
    );
    expect(confirms()).toHaveLength(1);
  });

  test('a live play that fails has the node revert its change instead of confirming it', async () => {
    plays('t1bast1', [true]);
    const failing = JSON.parse(report('t1bast1', true)) as {
      plays: { tasks: { hosts: Record<string, Record<string, unknown>> }[] }[];
    };
    const task = failing.plays[0]?.tasks[0]?.hosts['t1bast1'];
    if (task !== undefined) task['failed'] = true;
    writeFileSync(join(fake, 'apply-1.json'), JSON.stringify(failing));
    const run = await applyVm();
    expect(run.code).not.toBe(0);
    expect(run.stdout + run.stderr).toContain(
      'its change to SSH or the firewall is not kept (reverted c1: the node put back what the play changed)',
    );
    expect(confirms()).toHaveLength(1);
    expect(confirms()[0]).toContain(' bun controller/confirm.ts --revert t1bast1 ');
  });

  test('a pinned archive with the original helper confirms using that archive', async () => {
    rmSync(join(root, 'infra/ansible/controller/confirm.ts'));
    writeRepositoryFile(root, 'infra/ansible/controller/confirm', 'archive helper\n');
    commit();
    plays('t1bast1', [true, false]);
    expect((await applyVm()).code).toBe(0);
    expect(confirms()[0]).toContain(' controller/confirm t1bast1 ');
  });

  test('an archive without a confirmation helper is refused before any live play', async () => {
    rmSync(join(root, 'infra/ansible/controller/confirm.ts'));
    commit();
    plays('t1bast1', [true, false]);
    const run = await applyVm();
    expect(run.code).not.toBe(0);
    expect(run.stdout + run.stderr).toContain(
      'this revision has no controller confirmation program',
    );
    expect(playsSeen().every(({ mode }) => mode !== 'apply')).toBe(true);
    expect(confirms()).toHaveLength(0);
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

  test('refuses to apply to a test VM whose alias points at an address that is not loopback, before any run starts', async () => {
    plays('t1bast1', [true, false]);
    writeFileSync(join(fake, 'address'), '192.0.2.7');
    const run = await applyVm();
    expect(run.code).toBe(2);
    expect(run.stderr).toContain(
      'the SSH alias t1bast1 points at 192.0.2.7, which is not a loopback address, where every test VM is',
    );
    expect(existsSync(join(fake, 'applies'))).toBe(false);
  });

  test('an apply whose preview changed since it was approved, or whose vars did, is refused, and nothing is applied', async () => {
    plays('t1bast1', [true, false]);
    const vars = join(fake, 'vars.json');
    writeFileSync(vars, '{"a": 1}');
    const state = join(fake, 'changed.sqlite');
    const started = await converge(
      't1bast1',
      '--test-vms',
      '--vars',
      vars,
      '--apply',
      '--state',
      state,
    );
    writeFileSync(vars, '{"a": 2}');
    const varsChanged = await approve(state, started.stdout);
    expect(varsChanged.stdout).toContain(
      `the vars file ${vars} is not what the approved preview used`,
    );
    writeFileSync(vars, '{"a": 1}');
    plays('t1bast1', [true, false], 'other');
    const resumed = await puni.run(['workflow', 'next', '--state', state], root);
    expect(resumed.stdout).toContain('the preview changed since it was approved: approved');
    expect(existsSync(join(fake, 'applies'))).toBe(false);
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

  test('an unmanaged real node is previewed, and its apply is refused before any run starts, by the command and by puni workflow run', async () => {
    plays('m1bast1', [true, false]);
    const previewed = await converge('m1bast1');
    expect([previewed.code, previewed.stderr]).toEqual([0, '']);
    expect(previewed.stdout).toContain('m1bast1 would change 1 tasks');
    const unmanaged =
      'm1bast1 is a real node puni does not manage yet (its inventory gives no puniManagedFrom, or one still to come)';
    for (const args of [['--apply'], ['--apply', '--yes']]) {
      const refused = await converge('m1bast1', ...args);
      expect(refused.code).toBe(2);
      expect(refused.stderr).toContain(unmanaged);
    }
    const state = join(fake, 'direct.sqlite');
    const started = await puni.run(
      ['workflow', 'run', 'converge', '--state', state, '--input', 'node=m1bast1'],
      root,
    );
    expect(started.stdout).toContain('"task":"prepare"');
    expect(started.stdout).toContain(unmanaged);
    expect(runs().map(({ mode }) => mode)).toEqual(['check']);
    expect(existsSync(join(fake, 'applies'))).toBe(false);
  });

  test.each([
    [
      'no stamp',
      () => {
        rmSync(join(fake, 'cache', 'puni', 'infra-tests', 'bast.json'));
      },
    ],
    [
      'a failed stamp',
      () => {
        stampTest('bast', false);
      },
    ],
    [
      "a quick test's passing stamp",
      () => {
        stampTest('bast', true, 'quick');
      },
    ],
  ])(
    'a managed real node with %s of its type is refused before any run starts, naming the test to run',
    async (_, unstamp) => {
      unstamp();
      const refused = await converge('m2bast1', '--apply', '--yes');
      expect(refused.code).toBe(2);
      expect(refused.stderr).toContain('m2bast1 is a real node, applied only once');
      expect(refused.stderr).toContain('run puni dash ops vm test bast at this commit first');
      expect(playsSeen()).toEqual([]);
    },
  );

  test('a managed real node is applied once a person approves, through its alias, pinned to the key its preview found, with no agent', async () => {
    plays('m2bast1', [true, false]);
    process.env['SSH_AUTH_SOCK'] = join(fake, 'agent.sock');
    const agent = listenAt(join(fake, 'agent.sock'));
    try {
      const state = join(fake, 'managed.sqlite');
      const started = await converge('m2bast1', '--apply', '--yes', '--state', state);
      expect([started.code, started.stderr]).toEqual([0, '']);
      expect(started.stdout).toContain(`run state: ${state}\n`);
      expect(existsSync(join(recordsOf(), 'dash/runs'))).toBe(false);
      expect(started.stdout).toContain(
        '--yes did not approve it: m2bast1 is a real node, so a person approves its preview by its digest\n',
      );
      writeFileSync(join(fake, 'hostkey'), 'AAAAswapped');
      const done = await approve(state, started.stdout);
      expect(done.stdout).toContain('"status":"done"');
    } finally {
      agent.stop(true);
    }
    const reached = {
      inventory: {
        all: {
          children: {
            bast: {
              hosts: {
                m2bast1: {
                  puni_node_type: 'bast',
                  puni_test_machine: false,
                  ansible_host: 'm2bast1',
                },
              },
            },
          },
        },
      },
      connection: { ansible_host: 'm2bast1', ansible_user: 'ops', ansible_ssh_args: shared },
    };
    expect(runs()).toEqual([
      { ...reached, mode: 'check' },
      { ...reached, mode: 'check' },
      { ...reached, mode: 'apply' },
      { ...reached, mode: 'check' },
    ]);
    for (const n of [1, 2, 3, 4]) {
      expect(sshOf(n).knownHosts).toBe('puni-pinned ssh-ed25519 AAAAfirst\n');
      expect(sshOf(n).config).toContain('  ForwardAgent no\n');
      expect(sshOf(n).config).toContain(
        '  IdentitiesOnly yes\nHost m2bast1\n  HostName 127.0.0.1\n',
      );
      expect(sshOf(n).config).toContain('Host *\n  Include /home/controller/.ssh/config\n');
    }
    for (const line of playLines()) {
      expect(line).toContain(`--volume ${homedir()}/.ssh:/home/controller/.ssh:ro`);
      expect(line).not.toContain('SSH_AUTH_SOCK');
      expect(line).not.toContain('agent.sock');
    }
  });

  test('a test of its type started while a real node is applied does not stop its change being kept', async () => {
    plays('m2bast1', [true, false]);
    const state = join(fake, 'unproven.sqlite');
    const started = await converge('m2bast1', '--apply', '--state', state);
    writeFileSync(
      join(fake, 'on-apply'),
      `rm "${join(fake, 'cache', 'puni', 'infra-tests', 'bast.json')}"\n`,
    );
    const done = await approve(state, started.stdout);
    expect(existsSync(join(fake, 'on-apply'))).toBe(false);
    expect(done.stdout).toContain('"status":"done"');
    expect(confirms()).toHaveLength(1);
  });

  /** The records' nodes.json with m2bast1's puniManagedFrom withdrawn. */
  const withdrawnNodes = () =>
    readFileSync(join(recordsOf(), 'dash', 'ops', 'nodes.json'), 'utf8').replace(
      '"name":"m2bast1","ssh":"m2bast1","roles":[],"type":"bast","puniManagedFrom":"2026-12-01T00:00:00Z"',
      '"name":"m2bast1","ssh":"m2bast1","roles":[],"type":"bast"',
    );

  test.each([
    ['prepares its image', 'image'],
    ['checks no other converge of the node runs', 'ps'],
  ])(
    'a puniManagedFrom withdrawn while the apply %s stops it before anything is applied',
    async (_, hook) => {
      plays('m2bast1', [true, false]);
      const state = join(fake, 'withdrawn.sqlite');
      const started = await converge('m2bast1', '--apply', '--state', state);
      const nodes = join(recordsOf(), 'dash', 'ops', 'nodes.json');
      writeFileSync(join(fake, 'withdrawn.json'), withdrawnNodes());
      writeFileSync(
        join(fake, `on-${hook}`),
        [
          `cp "${join(fake, 'withdrawn.json')}" "${nodes}"`,
          `git -C "${recordsOf()}" -c user.name=t -c user.email=t@t commit -qam withdraw`,
          `git -C "${recordsOf()}" push -q origin HEAD`,
          '',
        ].join('\n'),
      );
      const refused = await approve(state, started.stdout);
      expect(existsSync(join(fake, `on-${hook}`))).toBe(false);
      expect(refused.stdout).toContain('"task":"apply"');
      expect(refused.stdout).toContain('m2bast1 is a real node puni does not manage yet');
      expect(runs().map(({ mode }) => mode)).toEqual(['check']);
    },
  );

  test('a puniManagedFrom withdrawn upstream, which the records clone has not pulled, is refused at apply', async () => {
    plays('m2bast1', [true, false]);
    const state = join(fake, 'behind.sqlite');
    const started = await converge('m2bast1', '--apply', '--state', state);
    const other = join(fake, 'other-records');
    runGit(fake, ['clone', '-q', join(dirname(root), 'records-origin.git'), other]);
    writeFileSync(join(other, 'dash', 'ops', 'nodes.json'), withdrawnNodes());
    runGit(other, ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qam', 'withdraw']);
    runGit(other, ['push', '-q', 'origin', 'HEAD']);
    const refused = await approve(state, started.stdout);
    expect(refused.stdout).toContain(
      'is behind its upstream branch, which may withdraw a puniManagedFrom',
    );
    expect(existsSync(join(fake, 'applies'))).toBe(false);
  });

  test('a puniManagedFrom not yet pushed to the records origin is refused at apply', async () => {
    plays('m2bast1', [true, false]);
    const state = join(fake, 'unpushed.sqlite');
    const started = await converge('m2bast1', '--apply', '--state', state);
    writeRepositoryFile(
      recordsOf(),
      'dash/ops/nodes.json',
      `${readFileSync(join(recordsOf(), 'dash', 'ops', 'nodes.json'), 'utf8')}\n`,
    );
    runGit(recordsOf(), ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qam', 'local']);
    const refused = await approve(state, started.stdout);
    expect(refused.stdout).toContain('has commits that are not pushed');
    expect(existsSync(join(fake, 'applies'))).toBe(false);
  });

  test('a real node with no known host key is not even previewed, and the error says how to read the key', async () => {
    plays('m2bast1', [true, false]);
    rmSync(join(fake, 'hostkey'));
    const previewed = await converge('m2bast1');
    expect(previewed.code).toBe(2);
    expect(previewed.stderr).toContain(
      `your known hosts (${fake}/known_hosts) hold no host key for [127.0.0.1]:2204, where the SSH alias m2bast1 leads; read it with ssh-keyscan -p 2204 127.0.0.1`,
    );
    expect(existsSync(join(fake, 'runs.log'))).toBe(false);
  });

  test('an agentproxy node refuses --yes and a caller that is not a person before any run starts', async () => {
    plays('m1agentproxy1', [true, false]);
    process.env['SSH_AUTH_SOCK'] = join(fake, 'agent.sock');
    const given = await converge('m1agentproxy1', '--apply', '--yes');
    expect(given.code).toBe(2);
    expect(given.stderr).toContain(
      'm1agentproxy1 is an agentproxy node, which only the owner applies, after reading its preview; an approval given in advance (--yes) is refused',
    );
    const kind = process.env['PUNI_ACTOR_KIND'];
    process.env['PUNI_ACTOR_KIND'] = 'agent';
    try {
      const byAgent = await converge('m1agentproxy1', '--apply');
      expect(byAgent.code).toBe(2);
      expect(byAgent.stderr).toContain('and the caller is not a person (agent)');
    } finally {
      process.env['PUNI_ACTOR_KIND'] = kind;
    }
    expect(existsSync(join(fake, 'runs.log'))).toBe(false);
  });

  test("the owner's agentproxy run passes the SSH agent socket in and no key file, shares no connection, and is refused when resumed by an agent", async () => {
    plays('m1agentproxy1', [true, false]);
    const state = join(fake, 'owner.sqlite');
    const started = await converge('m1agentproxy1', '--apply', '--state', state);
    expect([started.code, started.stderr]).toEqual([0, '']);
    const noSocket = await approve(state, started.stdout);
    expect(noSocket.stdout).toContain('"task":"apply"');
    expect(noSocket.stdout).toContain('SSH_AUTH_SOCK is not set');
    const socket = join(fake, 'agent.sock');
    process.env['SSH_AUTH_SOCK'] = socket;
    const notSocket = await puni.run(['workflow', 'next', '--state', state], root);
    expect(notSocket.stdout).toContain(`SSH_AUTH_SOCK names ${socket}, which is not a socket`);
    const agent = listenAt(socket);
    try {
      const kind = process.env['PUNI_ACTOR_KIND'];
      process.env['PUNI_ACTOR_KIND'] = 'agent';
      try {
        const resumed = await puni.run(['workflow', 'next', '--state', state], root);
        expect(resumed.stdout).toContain('"task":"apply"');
        expect(resumed.stdout).toContain('and the caller is not a person (agent)');
      } finally {
        process.env['PUNI_ACTOR_KIND'] = kind;
      }
      expect(existsSync(join(fake, 'applies'))).toBe(false);
      const owners = await puni.run(['workflow', 'next', '--state', state], root);
      expect(owners.stdout).toContain('"status":"done"');
    } finally {
      agent.stop(true);
    }
    expect(runs().map(({ mode, connection }) => [mode, connection])).toEqual(
      ['check', 'check', 'apply', 'check'].map((mode) => [
        mode,
        { ansible_host: 'm1agentproxy1', ansible_user: 'ops', ansible_ssh_args: unshared },
      ]),
    );
    expect(sshOf(1).config).toContain('  IdentityAgent none\n');
    for (const n of [2, 3, 4]) {
      expect(sshOf(n).config).toContain(
        '  IdentityAgent /run/puni/ssh-agent.sock\nHost m1agentproxy1.puni-login\n',
      );
    }
    const lines = playLines();
    expect(lines).toHaveLength(4);
    for (const line of lines) {
      // Of ~/.ssh only the configuration, known hosts and public keys, if there are any: no key
      // file. converge.test.ts in dash-ops fixes a home with a key pair and mounts only its .pub.
      const mounted = [...line.matchAll(/--volume (\S+):\/home\/controller\/\S+/gu)];
      for (const [, from = ''] of mounted) {
        expect(dirname(from)).toBe(`${homedir()}/.ssh`);
        expect(basename(from)).toMatch(/^(?:config|known_hosts|[^/]+\.pub)$/u);
      }
    }
    const withSocket = lines.filter((line) =>
      line.includes(`--volume ${socket}:/run/puni/ssh-agent.sock:ro`),
    );
    expect(withSocket).toHaveLength(3);
    expect(lines[0]).not.toContain('agent.sock');
  });

  test("an agent's preview of an agentproxy node gets no socket, even with SSH_AUTH_SOCK set", async () => {
    plays('m1agentproxy1', []);
    const socket = join(fake, 'agent.sock');
    process.env['SSH_AUTH_SOCK'] = socket;
    const agent = listenAt(socket);
    const kind = process.env['PUNI_ACTOR_KIND'];
    process.env['PUNI_ACTOR_KIND'] = 'agent';
    try {
      const previewed = await converge('m1agentproxy1');
      expect([previewed.code, previewed.stderr]).toEqual([0, '']);
    } finally {
      process.env['PUNI_ACTOR_KIND'] = kind;
      agent.stop(true);
    }
    const [line] = playLines();
    expect(line).toBeDefined();
    expect(line).not.toContain('agent.sock');
    expect(line).not.toContain('SSH_AUTH_SOCK');
    expect(sshOf(1).config).toContain('  IdentityAgent none\n');
  });
});
