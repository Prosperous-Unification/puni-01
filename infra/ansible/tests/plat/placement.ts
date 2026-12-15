#!/usr/bin/env bun
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { testVmRoot } from '../vm-root';

/**
 * The scenario "a label taken off", on a plat test VM that a full apply converged: a small workload
 * per placement label, then the role's own placement tasks run with one label fewer, then with it
 * back, as a changed line of the inventory and a converge would. Exactly that label's pods wait
 * while the others go on answering, and they run again once it is back.
 */

const namespace = 'puni-placement-scenario';
const ansible = resolve(import.meta.dirname, '../..');

interface Placement {
  readonly prefix: string;
  readonly value: string;
  readonly namespaceLabel: string;
  readonly labels: readonly string[];
}

interface Pod {
  readonly uid: string;
  readonly phase: string;
  readonly ip: string;
}

/** The value at `keys` of a JSON value, or undefined where a step is no object. */
function at(value: unknown, ...keys: readonly string[]): unknown {
  let found = value;
  for (const key of keys) {
    if (typeof found !== 'object' || found === null || Array.isArray(found)) return undefined;
    const step: unknown = Reflect.get(found, key);
    found = step;
  }
  return found;
}

function readPlacement(): Placement {
  const file = resolve(ansible, '../cluster/placement.json');
  const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
  const text = (...keys: readonly string[]) => {
    const found = at(parsed, ...keys);
    if (typeof found !== 'string') throw new Error(`${file} gives no ${keys.join('.')}`);
    return found;
  };
  const shares = at(parsed, 'shares');
  if (typeof shares !== 'object' || shares === null) throw new Error(`${file} gives no shares`);
  return {
    prefix: text('nodeLabel', 'prefix'),
    value: text('nodeLabel', 'value'),
    namespaceLabel: text('namespaceLabel'),
    labels: Object.keys(shares),
  };
}

function onVm(vm: string, argv: readonly string[]): string {
  const child = testVmRoot(vm, argv);
  if (child.exitCode !== 0) {
    throw new Error(`${argv.slice(0, 4).join(' ')} on ${vm} exited ${String(child.exitCode)}`);
  }
  return child.stdout.toString().trim();
}

const kubectl = (vm: string, ...args: string[]) =>
  onVm(vm, ['/usr/local/bin/k3s', 'kubectl', ...args]);

function workloads(placement: Placement, image: string): string {
  const deployment = (label: string) => ({
    apiVersion: 'apps/v1',
    kind: 'Deployment',
    metadata: { name: `placed-${label}`, namespace },
    spec: {
      replicas: 1,
      selector: { matchLabels: { app: `placed-${label}` } },
      template: {
        metadata: { labels: { app: `placed-${label}` } },
        spec: {
          nodeSelector: { [`${placement.prefix}${label}`]: placement.value },
          containers: [
            {
              name: 'ping',
              // Traefik's own image, which the server holds already: it answers /ping.
              image,
              imagePullPolicy: 'IfNotPresent',
              args: ['--ping=true', '--entryPoints.web.address=:8080', '--ping.entryPoint=web'],
              readinessProbe: { httpGet: { path: '/ping', port: 8080 }, periodSeconds: 2 },
              resources: {
                requests: { cpu: '10m', memory: '32Mi' },
                limits: { cpu: '100m', memory: '96Mi' },
              },
            },
          ],
        },
      },
    },
  });
  return JSON.stringify({
    apiVersion: 'v1',
    kind: 'List',
    items: [
      { apiVersion: 'v1', kind: 'Namespace', metadata: { name: namespace } },
      ...placement.labels.map(deployment),
    ],
  });
}

/** The pods of a label's workload that are not being deleted. */
function podsOf(vm: string, label: string): readonly Pod[] {
  const listed = kubectl(
    ...[vm, '--namespace', namespace, 'get', 'pods', '-l', `app=placed-${label}`, '-o'],
    'jsonpath={range .items[*]}{.metadata.uid}|{.status.phase}|{.status.podIP}|{.metadata.deletionTimestamp}{"\\n"}{end}',
  );
  return listed
    .split('\n')
    .map((line) => line.trim().split('|'))
    .filter(([uid = '', , , deleted = '']) => uid !== '' && deleted === '')
    .map(([uid = '', phase = '', ip = '']) => ({ uid, phase, ip }));
}

const answers = (vm: string, pod: Pod) =>
  pod.ip !== '' &&
  testVmRoot(vm, ['curl', '-fsS', '--max-time', '5', `http://${pod.ip}:8080/ping`]).exitCode === 0;

/** The role's placement tasks, in the controller image, with the test VM holding `labels`. */
function label(vm: string, image: string, placement: Placement, labels: readonly string[]): void {
  const vms = join(Bun.env['XDG_CACHE_HOME'] || join(homedir(), '.cache'), 'puni/test-vms');
  const directory = mkdtempSync(join(tmpdir(), 'puni-placement-'));
  try {
    chmodSync(directory, 0o755);
    const play = [
      '- hosts: all',
      '  become: true',
      '  gather_facts: false',
      '  tasks:',
      '    - ansible.builtin.include_role: { name: k3s_server, tasks_from: placement-inputs }',
      '    - ansible.builtin.include_role: { name: k3s_server, tasks_from: placement }',
      '',
    ].join('\n');
    writeFileSync(join(directory, 'play.yml'), play, { mode: 0o644 });
    writeFileSync(
      join(directory, 'inventory.json'),
      JSON.stringify({
        all: {
          hosts: {
            [vm]: {
              ansible_host: vm,
              ansible_ssh_args: `-F ${join(vms, 'ssh_config')} -o ControlMaster=no -o ControlPath=none`,
              puni_test_machine: true,
            },
          },
        },
      }),
      { mode: 0o644 },
    );
    writeFileSync(
      join(directory, 'vars.json'),
      JSON.stringify({
        puni_placement: { ...placement, nodes: {} },
        k3s_server_test_labels: labels,
      }),
      { mode: 0o644 },
    );
    const child = Bun.spawnSync([
      ...['docker', 'run', '--rm', '--network', 'host', '--workdir', '/work'],
      ...['-v', `${ansible}:/work:ro`, '-v', `${directory}:/puni:ro`, '-v', `${vms}:${vms}:ro`],
      ...['-e', 'ANSIBLE_CONFIG=/work/ansible.cfg', image],
      ...['ansible-playbook', '--inventory', '/puni/inventory.json', '/puni/play.yml'],
      ...['--extra-vars', '@/puni/vars.json'],
    ]);
    if (child.exitCode !== 0) {
      const output = `${child.stdout.toString()}${child.stderr.toString()}`;
      throw new Error(
        `the placement tasks failed (exit ${String(child.exitCode)}):\n${output.trimEnd().split('\n').slice(-12).join('\n')}`,
      );
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/** Polls `done` every two seconds until it holds or `seconds` pass. */
async function until(seconds: number, done: () => boolean): Promise<boolean> {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    if (done()) return true;
    await Bun.sleep(2000);
  }
  return done();
}

async function takeOneOff(vm: string, image: string): Promise<number> {
  if (!/^t\d+plat\d+$/u.test(vm)) throw new Error('name a disposable plat VM');
  if (!image || image.startsWith('-')) throw new Error('name the controller image');
  if (!Bun.which('docker')) throw new Error('Docker is required to run the controller image');
  const placement = readPlacement();
  const taken = placement.labels.at(-1);
  if (taken === undefined) throw new Error('infra/cluster/placement.json lists no label');
  const others = placement.labels.filter((one) => one !== taken);
  let failures = 0;
  const check = (claim: string, held: boolean) => {
    console.log(`  ${held ? 'ok' : 'FAILED'}: ${claim}`);
    if (!held) failures += 1;
  };
  const traefik = kubectl(
    vm,
    ...['--namespace', 'kube-system', 'get', 'deployment', 'traefik'],
    ...['-o', 'jsonpath={.spec.template.spec.containers[0].image}'],
  );
  let labelOff = false;
  try {
    onVm(vm, [
      'bash',
      '-c',
      'printf %s "$1" | /usr/local/bin/k3s kubectl apply -f -',
      'apply',
      workloads(placement, traefik),
    ]);
    const ready = await until(240, () =>
      placement.labels.every((one) => podsOf(vm, one).some((pod) => answers(vm, pod))),
    );
    check('a workload per label runs and answers', ready);
    if (!ready) return 1;
    const before = new Map(others.map((one) => [one, podsOf(vm, one).map((pod) => pod.uid)]));

    label(vm, image, placement, others);
    labelOff = true;
    check(
      `with ${taken} taken off, its pods wait for it`,
      await until(120, () => {
        const pods = podsOf(vm, taken);
        return pods.length > 0 && pods.every((pod) => pod.phase === 'Pending');
      }),
    );
    for (const one of others) {
      const pods = podsOf(vm, one);
      check(
        `${one} goes on answering, by the pods it had`,
        pods.map((pod) => pod.uid).join() === (before.get(one) ?? []).join() &&
          pods.every((pod) => answers(vm, pod)),
      );
    }

    label(vm, image, placement, placement.labels);
    labelOff = false;
    check(
      `with ${taken} back, its pods run and answer again`,
      await until(180, () => podsOf(vm, taken).some((pod) => answers(vm, pod))),
    );
  } finally {
    if (labelOff) label(vm, image, placement, placement.labels);
    testVmRoot(vm, [
      '/usr/local/bin/k3s',
      'kubectl',
      'delete',
      'namespace',
      namespace,
      '--wait=true',
    ]);
  }
  console.log(`${String(failures)} failed`);
  return failures === 0 ? 0 : 1;
}

try {
  process.exitCode = await takeOneOff(Bun.argv[2] ?? '', Bun.argv[3] ?? '');
} catch (error) {
  console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
