import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { testVmRoot } from '../vm-root';

/**
 * What the scenarios on a plat test VM share: kubectl on the VM as root, a throwaway git remote
 * inside its cluster that serves infra/cluster of the tested commit on main, as the repository
 * Argo CD reads, with the commits a scenario writes to it as merges would, units of the platform
 * delivered from it, and the k3s server role's placement
 * labels set as an inventory would set them. `puni dash ops vm test` runs each scenario from a
 * tree of that commit holding infra/ansible and infra/cluster side by side.
 */

const ansible = resolve(import.meta.dirname, '../..');

/** The namespace and the address of the throwaway remote, which the plat test vars give Argo CD. */
export const remoteNamespace = 'puni-remote';
export const remoteUrl = `git://git.${remoteNamespace}.svc.cluster.local/puni-01`;

/** Runs `argv` as root on the VM; its output, or an error naming the command and its exit. */
export function onVm(vm: string, argv: readonly string[]): string {
  if (!/^t\d+plat\d+$/u.test(vm)) throw new Error('name a disposable plat VM');
  const child = testVmRoot(vm, argv);
  if (child.exitCode !== 0) {
    throw new Error(`${argv.slice(0, 4).join(' ')} on ${vm} exited ${String(child.exitCode)}`);
  }
  return child.stdout.toString().trim();
}

/** The k3s kubectl of the VM. */
export const kubectl = (vm: string, ...args: string[]) =>
  onVm(vm, ['/usr/local/bin/k3s', 'kubectl', ...args]);

/** Applies one object, or a List of them, given as JSON. */
export function applyOnVm(vm: string, object: unknown): void {
  onVm(vm, [
    'bash',
    '-c',
    'printf %s "$1" | /usr/local/bin/k3s kubectl apply -f -',
    'apply',
    JSON.stringify(object),
  ]);
}

/** Polls `done` every two seconds until it holds or `seconds` pass. */
export async function until(seconds: number, done: () => boolean): Promise<boolean> {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    if (done()) return true;
    await Bun.sleep(2000);
  }
  return done();
}

/** The value at `keys` of a JSON value, or undefined where a step is no object. */
export function at(value: unknown, ...keys: readonly (string | number)[]): unknown {
  let found = value;
  for (const key of keys) {
    if (typeof found !== 'object' || found === null) return undefined;
    const step: unknown = Reflect.get(found, key);
    found = step;
  }
  return found;
}

/** The locked reference of the Argo CD image, which the remote runs too: it holds git. */
function argocdImage(): string {
  const versions: unknown = JSON.parse(readFileSync(resolve(ansible, 'versions.json'), 'utf8'));
  const images = at(versions, 'argocd', 'images');
  const image = Object.values(typeof images === 'object' && images !== null ? images : {}).find(
    (one): one is string => typeof one === 'string' && one.startsWith('quay.io/argoproj/argocd:'),
  );
  if (image === undefined) throw new Error('infra/ansible/versions.json locks no Argo CD image');
  return image;
}

/** infra/cluster of the tested commit, beside the tree's infra/ansible. */
export function clusterDirectory(): string {
  const directory = resolve(ansible, '../cluster');
  if (!existsSync(directory)) {
    throw new Error(
      `${directory} is missing: puni dash ops vm test runs a scenario from a tree holding infra/cluster beside infra/ansible`,
    );
  }
  return directory;
}

/** The objects of the remote: its namespace, the seed and a pod serving it by git's own protocol. */
function remoteObjects(seed: string, image: string): unknown {
  const labels = { app: 'git' };
  const script = [
    'set -eu',
    'mkdir -p "$HOME/work" && cd "$HOME/work" && tar -xzf /seed/seed.tgz',
    'git init -q -b main && git add -A',
    'git -c user.name=puni -c user.email=puni@example.test commit -qm "the tested commit\'s infra/cluster"',
    'git clone -q --bare "$HOME/work" "$HOME/puni-01"',
    'exec git daemon --reuseaddr --export-all --base-path="$HOME" --port=9418 "$HOME"',
  ].join('\n');
  return {
    apiVersion: 'v1',
    kind: 'List',
    items: [
      { apiVersion: 'v1', kind: 'Namespace', metadata: { name: remoteNamespace } },
      {
        apiVersion: 'v1',
        kind: 'ConfigMap',
        metadata: { name: 'seed', namespace: remoteNamespace },
        binaryData: { 'seed.tgz': seed },
      },
      {
        apiVersion: 'v1',
        kind: 'Pod',
        metadata: { name: 'git', namespace: remoteNamespace, labels },
        spec: {
          automountServiceAccountToken: false,
          securityContext: {
            runAsNonRoot: true,
            runAsUser: 999,
            seccompProfile: { type: 'RuntimeDefault' },
          },
          containers: [
            {
              name: 'git',
              image,
              imagePullPolicy: 'IfNotPresent',
              command: ['sh', '-c', script],
              env: [{ name: 'HOME', value: '/srv' }],
              ports: [{ containerPort: 9418 }],
              readinessProbe: { tcpSocket: { port: 9418 }, periodSeconds: 2 },
              resources: {
                requests: { cpu: '10m', memory: '32Mi' },
                limits: { cpu: '200m', memory: '128Mi' },
              },
              securityContext: { allowPrivilegeEscalation: false, capabilities: { drop: ['ALL'] } },
              volumeMounts: [
                { name: 'seed', mountPath: '/seed' },
                { name: 'srv', mountPath: '/srv' },
              ],
            },
          ],
          volumes: [
            { name: 'seed', configMap: { name: 'seed' } },
            { name: 'srv', emptyDir: {} },
          ],
        },
      },
      {
        apiVersion: 'v1',
        kind: 'Service',
        metadata: { name: 'git', namespace: remoteNamespace },
        spec: { selector: labels, ports: [{ name: 'git', port: 9418, targetPort: 9418 }] },
      },
    ],
  };
}

/** A throwaway remote of the tested commit's infra/cluster, at {@link remoteUrl}, ready to read. */
export async function throwawayRemote(vm: string): Promise<{ readonly close: () => void }> {
  const root = resolve(clusterDirectory(), '../..');
  const tar = Bun.spawnSync(['tar', '-czf', '-', '-C', root, 'infra/cluster']);
  if (tar.exitCode !== 0)
    throw new Error(`tar of ${root}/infra/cluster exited ${String(tar.exitCode)}`);
  const seed = Buffer.from(tar.stdout).toString('base64');
  if (seed.length > 900_000) throw new Error("infra/cluster is too large for the remote's seed");
  const close = () => {
    testVmRoot(vm, [
      '/usr/local/bin/k3s',
      'kubectl',
      'delete',
      'namespace',
      remoteNamespace,
      '--wait=true',
    ]);
  };
  close();
  applyOnVm(vm, remoteObjects(seed, argocdImage()));
  const ready = await until(
    240,
    () =>
      testVmRoot(vm, [
        ...['/usr/local/bin/k3s', 'kubectl', '--namespace', remoteNamespace],
        ...['wait', '--for=condition=Ready', 'pod/git', '--timeout=5s'],
      ]).exitCode === 0,
  );
  if (!ready) {
    close();
    throw new Error(`the throwaway remote did not become ready in ${remoteNamespace}`);
  }
  return { close };
}

/** Runs `script` by sh in the remote's pod with `args` as its own, and GIT as git that commits. */
export function onRemote(vm: string, script: string, args: readonly string[]): string {
  const git = 'git -c user.name=puni -c user.email=puni@example.test';
  const exec = `/usr/local/bin/k3s kubectl -n ${remoteNamespace} exec git -- sh -c "$1" remote`;
  const run = `set -eu; GIT='${git}'; ${script}`;
  return onVm(vm, ['bash', '-c', `${exec} "\${@:2}"`, 'remote', run, ...args]);
}

/** What git prints for `args` in the remote's repository, such as `show main:PATH`. */
export const gitOnRemote = (vm: string, ...args: string[]): string =>
  onRemote(vm, 'git -C "$HOME/puni-01" "$@"', args);

/**
 * Commits to the remote's main, as a merge would, what `script` changes at the root of a work tree
 * of main, run with `args` as its own; the commit's id.
 */
export const commitOnRemote = (vm: string, message: string, script: string, ...args: string[]) => {
  const commit = '$GIT commit -qm "$m" && git push -q "$HOME/puni-01" HEAD:main';
  const run = `m=$1; shift; cd "$HOME/work"; ${script}\ngit add -A && ${commit} && git rev-parse HEAD`;
  return onRemote(vm, run, [message, ...args]);
};

/** The placement labels, as infra/cluster/placement.json names them. */
export interface Placement {
  readonly prefix: string;
  readonly value: string;
  readonly namespaceLabel: string;
  readonly joinedTaint: string;
  readonly labels: readonly string[];
}

export function readPlacement(): Placement {
  const file = resolve(clusterDirectory(), 'placement.json');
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
    joinedTaint: text('joinedTaint'),
    labels: Object.keys(shares),
  };
}

/**
 * Runs the k3s server role's placement tasks from the controller image, with the VM holding
 * `labels`, as a changed line of the inventory and a converge would: the labels change and the
 * pods of a label taken off are made again, to wait for it.
 */
export function placeLabels(
  vm: string,
  image: string,
  placement: Placement,
  labels: readonly string[],
): void {
  if (!image || image.startsWith('-')) throw new Error('name the controller image');
  if (!Bun.which('docker')) throw new Error('Docker is required to run the controller image');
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
    const host = {
      ansible_host: vm,
      ansible_ssh_args: `-F ${join(vms, 'ssh_config')} -o ControlMaster=no -o ControlPath=none`,
      puni_test_machine: true,
    };
    writeFileSync(
      join(directory, 'inventory.json'),
      JSON.stringify({ all: { hosts: { [vm]: host } } }),
      { mode: 0o644 },
    );
    const { prefix, value, namespaceLabel } = placement;
    const inputs = { prefix, value, namespaceLabel, labels: placement.labels, nodes: {} };
    writeFileSync(
      join(directory, 'vars.json'),
      JSON.stringify({ puni_placement: inputs, k3s_server_test_labels: labels }),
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

/** The name of the scenario's Application of a platform unit, as the set platform would name it. */
export const scenarioApplication = (unit: string) => `puni-scenario-${unit}`;

/**
 * Delivers the platform unit `unit` from the throwaway remote by an Application of the project
 * platform, which syncs it as the set platform syncs a released unit; from `path` when the unit is
 * a fixture's. Deleting that Application deletes what it made, so the VM is left as it was.
 */
export function deliverUnit(
  vm: string,
  unit: string,
  path = `infra/cluster/platform/${unit}`,
): void {
  const set = JSON.parse(
    kubectl(vm, '--namespace', 'argocd', 'get', 'applicationset', 'platform', '-o', 'json'),
  ) as unknown;
  const template = at(set, 'spec', 'template', 'spec');
  applyOnVm(vm, {
    apiVersion: 'argoproj.io/v1alpha1',
    kind: 'Application',
    metadata: {
      name: scenarioApplication(unit),
      namespace: 'argocd',
      finalizers: ['resources-finalizer.argocd.argoproj.io'],
    },
    spec: {
      project: at(template, 'project'),
      source: {
        repoURL: remoteUrl,
        targetRevision: 'main',
        path,
      },
      destination: at(template, 'destination'),
      syncPolicy: at(template, 'syncPolicy'),
    },
  });
}

/** Waits up to `seconds` for the scenario's Application of `unit`, as {@link awaitApplication}. */
export const awaitDelivery = (vm: string, unit: string, seconds: number): Promise<string> =>
  awaitApplication(vm, scenarioApplication(unit), seconds);

/**
 * Waits up to `seconds` for the Application `name` to be there, synced and healthy; empty then,
 * else what it says of its sync, health, last operation and conditions. Argo CD's first read of a
 * remote just made can outlast its deadline and is retried only minutes later, so it is asked to
 * refresh again each time it has taken the last ask, which it does by dropping the annotation.
 */
export async function awaitApplication(vm: string, name: string, seconds: number): Promise<string> {
  const refresh = 'argocd.argoproj.io/refresh';
  const get = ['-n', 'argocd', 'get', 'application', name, '--ignore-not-found', '-o', 'json'];
  const application = () => {
    const found = kubectl(vm, ...get);
    return found === '' ? undefined : (JSON.parse(found) as unknown);
  };
  const said = (found: unknown) => {
    const status = (...keys: string[]) => String(at(found, 'status', ...keys));
    const conditions = at(found, 'status', 'conditions');
    return [
      `${status('sync', 'status')} ${status('health', 'status')}`,
      `operation ${status('operationState', 'phase')}: ${status('operationState', 'message')}`,
      ...(Array.isArray(conditions) ? (conditions as unknown[]) : []).map(
        (condition) => `${String(at(condition, 'type'))}: ${String(at(condition, 'message'))}`,
      ),
    ].join('; ');
  };
  let last = '';
  const synced = await until(seconds, () => {
    const found = application();
    last = found === undefined ? `no Application ${name}` : said(found);
    if (last.startsWith('Synced Healthy;')) return true;
    if (found !== undefined && at(found, 'metadata', 'annotations', refresh) === undefined) {
      kubectl(
        ...[vm, '--namespace', 'argocd', 'annotate', 'application', name],
        ...['--overwrite', `${refresh}=normal`],
      );
    }
    return false;
  });
  return synced ? '' : last;
}

/** Deletes the scenario's Applications of `units`, last first, and with them what each made. */
export function removeUnits(vm: string, units: readonly string[]): void {
  for (const unit of [...units].reverse()) {
    testVmRoot(vm, [
      ...['/usr/local/bin/k3s', 'kubectl', '--namespace', 'argocd', 'delete', 'application'],
      ...[scenarioApplication(unit), '--ignore-not-found', '--wait=true', '--timeout=300s'],
    ]);
  }
}

/** What kubectl on the VM prints as JSON for `args`. */
export const jsonOnVm = (vm: string, ...args: string[]): unknown =>
  JSON.parse(kubectl(vm, ...args, '-o', 'json')) as unknown;

/**
 * What the cluster says to `object` made by a dry run on the server: empty when it takes it. It is
 * made as the cluster's admin, or as the user `as`, such as an app's account delivery.
 */
export function refusalOf(vm: string, object: unknown, as = ''): string {
  const child = testVmRoot(vm, [
    'bash',
    '-c',
    'printf %s "$1" | /usr/local/bin/k3s kubectl create --dry-run=server ${2:+--as="$2"} -f - 2>&1 >/dev/null',
    'create',
    JSON.stringify(object),
    as,
  ]);
  return child.exitCode === 0 ? '' : child.stdout.toString().trim();
}

/** Each pod of a namespace, or those with `selector`, as uid|phase|deletionTimestamp. */
export function podsOf(vm: string, namespace: string, selector = ''): readonly string[] {
  return kubectl(
    ...[vm, '--namespace', namespace, 'get', 'pods', ...(selector ? ['-l', selector] : []), '-o'],
    'jsonpath={range .items[*]}{.metadata.uid}|{.status.phase}|{.metadata.deletionTimestamp}{"\\n"}{end}',
  )
    .split('\n')
    .filter((line) => line.trim() !== '');
}

/** Whether there are pods and each runs, none being deleted. */
export const allRunning = (pods: readonly string[]) =>
  pods.length > 0 && pods.every((pod) => pod.endsWith('|Running|'));

/** The node's own IPv4 addresses, but those of the cluster's interfaces and the scenarios' own. */
export function nodeAddresses(vm: string): readonly string[] {
  return onVm(vm, ['ip', '-4', '-o', 'addr', 'show', 'scope', 'global'])
    .split('\n')
    .map((line) => line.trim().split(/\s+/u))
    .filter(([, device = '']) => !/^(?:cni|flannel|veth|puni-)/u.test(device))
    .map((fields) => (fields[3] ?? '').replace(/\/\d+$/u, ''))
    .filter((address) => address !== '');
}

/**
 * A Deployment in `namespace` that selects `label` and answers /ping, on Traefik's own image,
 * which the server holds already.
 */
export function pingWorkload(
  vm: string,
  placement: Placement,
  namespace: string,
  label: string,
): unknown {
  const image = kubectl(
    ...[vm, '--namespace', 'kube-system', 'get', 'deployment', 'traefik'],
    ...['-o', 'jsonpath={.spec.template.spec.containers[0].image}'],
  );
  const name = `placed-${label}`;
  const container = {
    name: 'ping',
    image,
    imagePullPolicy: 'IfNotPresent',
    args: ['--ping=true', '--entryPoints.web.address=:8080', '--ping.entryPoint=web'],
    readinessProbe: { httpGet: { path: '/ping', port: 8080 }, periodSeconds: 2 },
    resources: { limits: { cpu: '100m', memory: '96Mi' } },
  };
  return {
    apiVersion: 'apps/v1',
    kind: 'Deployment',
    metadata: { name, namespace },
    spec: {
      replicas: 1,
      selector: { matchLabels: { app: name } },
      template: {
        metadata: { labels: { app: name } },
        spec: {
          nodeSelector: { [`${placement.prefix}${label}`]: placement.value },
          containers: [container],
        },
      },
    },
  };
}
