import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { testVmRoot } from '../vm-root';

/**
 * What the scenarios on a plat test VM share: kubectl on the VM as root, and a throwaway git
 * remote inside its cluster that serves infra/cluster of the tested commit on main, as the
 * repository Argo CD reads. `puni dash ops vm test` runs each scenario from a tree of that commit
 * holding infra/ansible and infra/cluster side by side.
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
