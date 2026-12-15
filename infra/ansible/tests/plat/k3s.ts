#!/usr/bin/env bun
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { testVmRoot } from '../vm-root';

const usage = 'usage: bun k3s.ts TEST_PLAT_VM CONTROLLER_IMAGE';
const ansible = resolve(import.meta.dirname, '../..');
const vms = join(Bun.env['XDG_CACHE_HOME'] || join(homedir(), '.cache'), 'puni/test-vms');
const server = '/var/lib/rancher/k3s/server';
const k3s = '/usr/local/bin/k3s';

/** Read on the VM: the live Secrets whose newest revision, or the value it keeps of the one before, is plain. */
const plainSecretsProgram = `
import { Database } from 'bun:sqlite';
const datastore = new Database('${server}/db/state.db', { readonly: true });
const encrypted = (column) => "CAST(substr(" + column + ", 1, 8) AS TEXT) = 'k8s:enc:'";
const rows = datastore.query(
  "SELECT name FROM kine AS newest WHERE name LIKE '/registry/secrets/%' AND deleted = 0" +
  " AND id = (SELECT max(id) FROM kine WHERE name = newest.name)" +
  " AND NOT (" + encrypted('value') + " AND (coalesce(length(old_value), 0) = 0 OR " + encrypted('old_value') + "))"
).all();
console.log(rows.map((row) => row.name).join(' '));
`;

const [, , vm = '', image = ''] = Bun.argv;
let failures = 0;

function check(label: string, passed: boolean): void {
  console.log(`  ${passed ? 'ok' : 'FAILED'}: ${label}`);
  if (!passed) failures += 1;
}

/** Runs a command as root on the VM, and throws when it fails. */
function runOnVm(...args: string[]): string {
  const child = testVmRoot(vm, args);
  if (child.exitCode !== 0) {
    throw new Error(`${args.slice(0, 4).join(' ')} exited ${String(child.exitCode)} on ${vm}`);
  }
  return child.stdout.toString().trim();
}

async function waitUntil(what: string, seconds: number, holds: () => boolean): Promise<void> {
  const end = Date.now() + seconds * 1000;
  while (!holds()) {
    if (Date.now() > end) throw new Error(`${what}: not within ${String(seconds)} s`);
    await Bun.sleep(5000);
  }
}

/** Whether a file of the datastore holds the text, in any revision or in a page it has freed. */
function datastoreHolds(text: string): boolean {
  const script = `grep --quiet --text --fixed-strings --regexp="$1" ${server}/db/state.db*`;
  const { exitCode } = testVmRoot(vm, ['bash', '-c', script, 'grep', text]);
  if (exitCode !== 0 && exitCode !== 1) {
    throw new Error(`reading the datastore's files exited ${String(exitCode)}`);
  }
  return exitCode === 0;
}

const plainSecrets = () => runOnVm('/usr/local/bin/bun', '-e', plainSecretsProgram);

function createSecret(name: string): { readonly name: string; readonly text: string } {
  const text = `plain-${name}-${crypto.randomUUID()}`;
  runOnVm(k3s, 'kubectl', 'create', 'secret', 'generic', name, `--from-literal=text=${text}`);
  return { name, text };
}

function readSecret(name: string): string {
  const encoded = runOnVm(k3s, 'kubectl', 'get', 'secret', name, '--output=jsonpath={.data.text}');
  return Buffer.from(encoded, 'base64').toString();
}

const answersApi = () =>
  testVmRoot(vm, [k3s, 'kubectl', 'get', 'serviceaccount', 'default']).exitCode === 0;

/** Leaves the VM with a new cluster whose k3s runs with the role's settings but for encryption. */
async function startPlainCluster(): Promise<void> {
  runOnVm('systemctl', 'stop', 'k3s.service');
  const cluster = ['db', 'cred', 'tls', 'token', 'node-token', 'agent-token'];
  runOnVm('rm', '-rf', ...cluster.map((name) => `${server}/${name}`));
  runOnVm('sed', '-i', '/^secrets-encryption:/d', '/etc/rancher/k3s/config.yaml');
  runOnVm('systemctl', 'start', 'k3s.service');
  await waitUntil('the new cluster answers', 120, answersApi);
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null;

/**
 * What converge hands the play as puni_placement, read from infra/cluster/placement.json, with no
 * server named: the role takes a test VM's own labels from its test vars.
 */
function placementOfTestVm(): Readonly<Record<string, unknown>> {
  const file = resolve(ansible, '../cluster/placement.json');
  const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
  const label = isRecord(parsed) ? parsed['nodeLabel'] : undefined;
  const shares = isRecord(parsed) ? parsed['shares'] : undefined;
  if (!isRecord(parsed) || !isRecord(label) || !isRecord(shares)) {
    throw new Error(`${file} gives no nodeLabel or shares`);
  }
  return {
    prefix: label['prefix'],
    value: label['value'],
    namespaceLabel: parsed['namespaceLabel'],
    labels: Object.keys(shares),
    nodes: {},
  };
}

/** Applies the platform server's playbook to the VM, k3s's role with those that always run. */
function applyPlaybook(files: string): readonly string[] {
  const changeId = `${vm}-k3s-${String(Date.now())}`;
  writeFileSync(
    join(files, 'inventory.json'),
    JSON.stringify({
      all: {
        children: {
          plat: { hosts: { [vm]: { puni_node_type: 'plat', puni_test_machine: true } } },
        },
      },
    }),
  );
  writeFileSync(
    join(files, 'connection.json'),
    JSON.stringify({
      ansible_user: 'ops',
      ansible_ssh_args: `-F ${vms}/ssh_config -o ControlMaster=no -o ControlPath=none`,
      guard_change_id: changeId,
      puni_only_roles: ['guard', 'base', 'platform_host', 'k3s_server'],
      puni_placement: placementOfTestVm(),
    }),
  );
  const runController = (settings: readonly string[], command: readonly string[]) =>
    Bun.spawnSync(
      [
        ...['docker', 'run', '--rm', '--name', `puni-converge-${vm}`, '--network', 'host'],
        ...['--workdir', '/work', '--volume', `${ansible}:/work:ro`],
        ...['--volume', `${files}:/puni:ro`, '--volume', `${vms}:${vms}:ro`],
        ...['ANSIBLE_CONFIG=/work/ansible.cfg', ...settings].flatMap((one) => ['--env', one]),
        ...[image, ...command],
      ],
      { stderr: 'inherit' },
    );
  const played = runController(
    ['ANSIBLE_STDOUT_CALLBACK=ansible.posix.json'],
    [
      ...['ansible-playbook', '--inventory', '/puni/inventory.json', 'playbooks/plat.yml'],
      ...['--extra-vars', `@${vms}/vms/${vm}/fixtures/test-vars.json`],
      ...['--extra-vars', '@/puni/connection.json'],
    ],
  );
  const confirmed = runController(
    [
      `PUNI_SSH_ARGS=-F ${vms}/ssh_config`,
      `PUNI_LOGIN_HOST=${vm}`,
      `PUNI_KEYS=${vms}`,
      `PUNI_JUMP_KNOWN_HOSTS=${vms}/vms/${vm}/jump_known_hosts`,
    ],
    [
      ...['bun', 'controller/confirm.ts', ...(played.exitCode === 0 ? [] : ['--revert'])],
      ...[vm, changeId],
    ],
  );
  const tasks = tasksOf(played.stdout.toString());
  if (played.exitCode !== 0) {
    throw new Error(`the apply failed at: ${tasks.failed.join('; ') || 'no task it names'}`);
  }
  if (confirmed.exitCode !== 0) throw new Error('the apply was not confirmed');
  return tasks.changed;
}

const recordsOf = (value: unknown) => (Array.isArray(value) ? value.filter(isRecord) : []);

/** The names of the tasks a play changed the VM by, and of those that failed. */
function tasksOf(report: string) {
  const played: unknown = JSON.parse(report);
  const tasks = recordsOf(isRecord(played) ? played['plays'] : undefined).flatMap((play) =>
    recordsOf(play['tasks']),
  );
  if (tasks.length === 0) throw new Error('the play reports no task');
  const named = (how: 'changed' | 'failed') =>
    tasks.flatMap(({ task, hosts }) => {
      const outcome = isRecord(hosts) ? hosts[vm] : undefined;
      return isRecord(outcome) && outcome[how] === true && isRecord(task)
        ? [String(task['name'])]
        : [];
    });
  return { changed: named('changed'), failed: named('failed') };
}

/** Makes k3s drop every revision there is now: it keeps the last thousand, and compacts every five minutes. */
async function ageRevisions(): Promise<void> {
  const script = `for n in $(seq 1100); do printf -- '---\\napiVersion: v1\\nkind: ConfigMap\\nmetadata: { name: age-%s }\\n' "$n"; done | ${k3s} kubectl create --namespace=aging --filename=- >/dev/null`;
  const oldest = `import { Database } from 'bun:sqlite'; console.log(new Database('${server}/db/state.db', { readonly: true }).query("SELECT max(id) AS newest, (SELECT max(prev_revision) FROM kine WHERE name = 'compact_rev_key') AS compacted FROM kine").values().join())`;
  const revisions = () =>
    runOnVm('/usr/local/bin/bun', '-e', oldest)
      .split(',')
      .map((one) => Number(one));
  const newest = revisions()[0] ?? Number.NaN;
  runOnVm(k3s, 'kubectl', 'create', 'namespace', 'aging');
  runOnVm('bash', '-c', script);
  await waitUntil(
    'k3s drops the old revisions',
    900,
    () => (revisions()[1] ?? Number.NaN) >= newest,
  );
}

/** Tries the role on a cluster that began without encryption, as the first platform server's did. */
async function tryEncryption(files: string): Promise<void> {
  await startPlainCluster();
  const early = createSecret('early');
  console.log('A cluster that began without encryption');
  check('its datastore holds a Secret in plain text', datastoreHolds(early.text));

  console.log('An apply encrypts it');
  applyPlaybook(files);
  const late = createSecret('late');
  const plain = plainSecrets();
  check(`no Secret's newest revision is plain${plain && `: ${plain}`}`, plain === '');
  for (const { name, text } of [early, late]) {
    check(`the ${name} Secret is read through the API`, readSecret(name) === text);
  }
  const changed = applyPlaybook(files);
  check(
    `a second apply changes nothing${changed.map((one) => `; ${one}`).join('')}`,
    changed.length === 0,
  );

  console.log(
    "Once k3s has dropped the old revisions and started again, they are nowhere in the datastore's files",
  );
  await ageRevisions();
  runOnVm('systemctl', 'restart', 'k3s.service');
  await waitUntil('the cluster answers after its restart', 120, answersApi);
  // k3s vacuums its file as it starts, through the write-ahead log.
  await waitUntil('the early Secret leaves the files', 300, () => !datastoreHolds(early.text));
  for (const { name, text } of [early, late]) {
    check(`the files hold nothing of the ${name} Secret`, !datastoreHolds(text));
    check(`the ${name} Secret is still read through the API`, readSecret(name) === text);
  }
}

async function run(): Promise<number> {
  if (!/^t\d+plat\d+$/u.test(vm) || image === '') {
    console.error(usage);
    return 2;
  }
  const vars = join(vms, 'vms', vm, 'fixtures/test-vars.json');
  if (!existsSync(vars)) {
    throw new Error(`${vars} is missing; puni dash ops vm test plat writes it and runs this`);
  }
  const files = mkdtempSync(join(tmpdir(), 'puni-k3s-'));
  try {
    chmodSync(files, 0o755);
    await tryEncryption(files);
  } finally {
    rmSync(files, { recursive: true, force: true });
  }
  console.log(failures > 0 ? `${String(failures)} check(s) failed` : 'every check passed');
  return failures > 0 ? 1 : 0;
}

try {
  process.exitCode = await run();
} catch (error) {
  console.log(`error: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
