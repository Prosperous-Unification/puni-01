import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import {
  type Placement,
  allRunning,
  clusterDirectory,
  at,
  kubectl,
  onVm,
  podsOf,
  refusalOf,
  until,
} from '../../../tests/plat/cluster';
import { testVmRoot } from '../../../tests/vm-root';

/**
 * What the VM proofs of CI's disk share, which tests/plat/ci.ts runs on a plat test VM: CI's disk
 * as this role makes it, the scenario "full CI disk", the cluster's refusal of a claim of another
 * class, and the role run with the label ci off or on, as a line of the inventory and a converge
 * would run it.
 */

export type Check = (claim: string, held: boolean, detail?: string) => void;

/** How a proof starts a CI workflow of one step, within CI's fence, and reads its phase. */
export interface CiWorkflows {
  readonly start: (name: string, spec: Record<string, unknown>, container: object) => void;
  readonly phaseOf: (name: string) => string;
}

const ansible = resolve(import.meta.dirname, '../../..');
// The app of infra/cluster/fixtures that stands for prod's.
const standIn = 'stand-in';
const ci = 'ci';
// A public image by digest, which holds a shell, wget and an HTTP server.
const busybox =
  'docker.io/library/busybox:1.37.0@sha256:5b0da975d434fb4475a57a353c505122dffbe8b066b7414a3a4391e20bc41028';

/** CI's disk on a plat test VM: where this role mounts it, its image, its size, its claims' class. */
export function readCiDisk(): {
  readonly path: string;
  readonly image: string;
  readonly bytes: number;
  readonly storageClass: string;
} {
  const read = (path: string) => readFileSync(join(ansible, path), 'utf8');
  const constants = read('roles/ci_host/vars/main.yml');
  const constant = (name: string) =>
    new RegExp(`^${name}: (\\S+)$`, 'mu').exec(constants)?.[1] ?? '';
  const vars: unknown = JSON.parse(read('tests/plat/test-vars.json'));
  const storage = read('../cluster/platform/ci/storage.yaml');
  const disk = {
    path: constant('ci_host_disk_path'),
    image: constant('ci_host_disk_image'),
    bytes: Number(at(vars, 'ci_host_disk_gib')) * 2 ** 30,
    storageClass: /^kind: StorageClass\nmetadata:\n {2}name: (\S+)$/mu.exec(storage)?.[1] ?? '',
  };
  if (Object.values(disk).some((value) => value === '' || Number.isNaN(value))) {
    throw new Error(
      `CI's disk is not known from ci_host and the plat test vars: ${JSON.stringify(disk)}`,
    );
  }
  return disk;
}

/**
 * What a CI workflow gives what Argo's controller adds to each pod, which the cluster demands: a
 * limit on the files of its containers init and wait, and a size for its volumes var-run-argo and
 * tmp-dir-argo (argo-workflows v4.1.7, workflow/controller/workflowpod.go, createVolumes).
 */
export const argoPodPatch = JSON.stringify({
  initContainers: [{ name: 'init', resources: { limits: { 'ephemeral-storage': '64Mi' } } }],
  containers: [{ name: 'wait', resources: { limits: { 'ephemeral-storage': '64Mi' } } }],
  volumes: ['var-run-argo', 'tmp-dir-argo'].map((name) => ({
    name,
    emptyDir: { sizeLimit: '256Mi' },
  })),
});

/**
 * How a CI workflow's claims go: with the workflow, failed or not. Argo's default keeps a failed
 * workflow's claims, which would hold CI's disk until someone deletes the workflow.
 */
export const claimsGoWithTheWorkflow = { strategy: 'OnWorkflowCompletion' } as const;

/** An ephemeral volume's claim of 1 GiB of `storageClassName`, or of the server's default class. */
export const claimOf = (storageClassName: string | undefined) => ({
  volumeClaimTemplate: {
    spec: {
      ...(storageClassName === undefined ? {} : { storageClassName }),
      accessModes: ['ReadWriteOnce'],
      resources: { requests: { storage: '1Gi' } },
    },
  },
});

/** The cluster refuses a claim in ci of another class or of the default one, and takes CI's. */
export function proveClaimRefusals(vm: string, check: Check): void {
  const disk = readCiDisk();
  for (const [fault, storageClassName] of [
    ['of another storage class', 'local-path'],
    ["of the server's default class", undefined],
    ["of CI's disk", disk.storageClass],
  ] as const) {
    const claim = {
      ...{ apiVersion: 'v1', kind: 'PersistentVolumeClaim' },
      metadata: { name: 'outside', namespace: ci },
      ...claimOf(storageClassName).volumeClaimTemplate,
    };
    const said = refusalOf(vm, claim);
    if (storageClassName === disk.storageClass) {
      check(`the cluster takes a claim ${fault}`, said === '', said);
    } else {
      check(`the cluster refuses a claim ${fault}`, said.includes("'ci-claims'"), said);
    }
  }
}

/**
 * The stand-in app of infra/cluster/fixtures as prod runs it, rendered on the VM into `namespace`,
 * with a container beside it that writes a line to its own file on the server's disk each second
 * and serves the file; its pod's address.
 */
async function placeProdStandIn(vm: string, namespace: string): Promise<string> {
  const apps = join(clusterDirectory(), 'fixtures/apps');
  const tar = Bun.spawnSync(['tar', '-czf', '-', '-C', apps, standIn]);
  if (tar.exitCode !== 0) throw new Error(`tar of the stand-in app exited ${String(tar.exitCode)}`);
  const writer = {
    ...{ name: 'writer', image: busybox },
    command: ['sh', '-c', 'httpd -p 8080 -h /w; while true; do date +%s >> /w/log; sleep 1; done'],
    resources: { limits: { cpu: '50m', memory: '32Mi' } },
    volumeMounts: [{ name: 'data', mountPath: '/w' }],
  };
  const volumes = [{ name: 'data', emptyDir: { sizeLimit: '64Mi' } }];
  const deployment = {
    ...{ apiVersion: 'apps/v1', kind: 'Deployment', metadata: { name: standIn } },
    spec: { template: { spec: { containers: [writer], volumes } } },
  };
  // Prod's host would route to it beside prod's own stand-in.
  const ingress = {
    ...{ apiVersion: 'networking.k8s.io/v1', kind: 'Ingress', metadata: { name: standIn } },
    $patch: 'delete',
  };
  const kustomization = {
    ...{ namespace, resources: ['../stand-in/prod'] },
    patches: [
      { target: { kind: 'Deployment', name: standIn }, patch: JSON.stringify(deployment) },
      { target: { kind: 'Ingress', name: standIn }, patch: JSON.stringify(ingress) },
    ],
  };
  onVm(vm, [
    'bash',
    '-c',
    [
      'set -euo pipefail',
      'directory=$(mktemp -d) && trap \'rm -rf "$directory"\' EXIT',
      'printf %s "$1" | base64 -d | tar -xz -C "$directory"',
      'mkdir "$directory/scenario" && printf %s "$2" > "$directory/scenario/kustomization.yaml"',
      '/usr/local/bin/k3s kubectl kustomize "$directory/scenario" | /usr/local/bin/k3s kubectl apply -f -',
    ].join('\n'),
    'stand-in',
    Buffer.from(tar.stdout).toString('base64'),
    JSON.stringify(kustomization),
  ]);
  const selector = `app.kubernetes.io/name=${standIn}`;
  if (!(await until(240, () => allRunning(podsOf(vm, namespace, selector))))) {
    throw new Error(`the stand-in app of infra/cluster/fixtures did not run in ${namespace}`);
  }
  const address = ['get', 'pod', '-l', selector, '-o', 'jsonpath={.items[0].status.podIP}'];
  return kubectl(vm, '--namespace', namespace, ...address);
}

/**
 * The scenario "full CI disk": a workflow writes without end on a claim of CI's disk and fails for
 * want of space, and its claim goes with it. Meanwhile prod's stand-in, in `namespace`, answers
 * and writes each time it is asked, and the server's free space stays as it was, within what the
 * stand-in, the logs and the cluster write in that time.
 */
export async function proveFullDisk(
  vm: string,
  namespace: string,
  { workflows, check }: { readonly workflows: CiWorkflows; readonly check: Check },
): Promise<void> {
  const disk = readCiDisk();
  const free = () =>
    Number(
      onVm(vm, ['df', '--output=avail', '-B1', dirname(disk.image)])
        .split('\n')
        .at(-1),
    );
  const address = await placeProdStandIn(vm, namespace);
  check("prod's stand-in, the app of infra/cluster/fixtures, runs", address !== '');
  /** The lines of the stand-in's file, or -1 when the app or its file does not answer. */
  const written = () => {
    const app = testVmRoot(vm, ['curl', '-sfm4', '-o/dev/null', `http://${address}:3000/health`]);
    const child = testVmRoot(vm, ['curl', '-sfm4', `http://${address}:8080/log`]);
    const answered = app.exitCode === 0 && child.exitCode === 0;
    return answered ? child.stdout.toString().split('\n').length : -1;
  };
  const [before, first] = [free(), written()];
  const claim = { metadata: { name: 'work' }, ...claimOf(disk.storageClass).volumeClaimTemplate };
  // Its own deadline, not the scenario's 600 seconds: a test VM's disk may write slower than the
  // 7 MB a second that fills 4 GiB in 600, and a workflow ended by its deadline proves nothing.
  const deadline = 1800;
  workflows.start(
    'fill',
    { volumeClaimTemplates: [claim], activeDeadlineSeconds: deadline },
    {
      // Direct writes: through the page cache, the dirty pages count against the pod's memory limit
      // and the kernel kills it before the disk is full.
      command: [
        'sh',
        '-c',
        'df -B1 /work | tail -n 1; exec dd if=/dev/zero of=/work/fill bs=1M oflag=direct',
      ],
      volumeMounts: [{ name: 'work', mountPath: '/work' }],
    },
  );
  const answers: number[] = [];
  const ended = await until(deadline + 120, () => {
    answers.push(written());
    return ['Succeeded', 'Failed', 'Error'].includes(workflows.phaseOf('fill'));
  });
  const [after, last] = [free(), written()];
  const log = kubectl(
    ...[vm, '--namespace', ci, 'logs', '-l', 'workflows.argoproj.io/workflow=fill'],
    ...['-c', 'main', '--tail=-1'],
  );
  const phase = workflows.phaseOf('fill');
  const full = ended && phase === 'Failed' && log.includes('No space left on device');
  // Why it ended, read before the scenario's cleanup deletes the workflow and its pod.
  const why = [
    kubectl(vm, '--namespace', ci, 'get', 'workflow', 'fill', '-o', 'jsonpath={.status.message}'),
    kubectl(
      ...[vm, '--namespace', ci, 'get', 'pods', '-l', 'workflows.argoproj.io/workflow=fill'],
      ...[
        '-o',
        'jsonpath={range .items[*].status.containerStatuses[*]}{.name}:{.state.terminated.reason}:{.state.terminated.exitCode} {end}',
      ],
    ),
    log.trim().split('\n').slice(-2).join(' | '),
  ];
  check(
    'a CI pod that writes without end fails for want of space',
    full,
    [phase, ...why].join('; '),
  );
  const size = Number(/^\S+\s+(\d+)\s/mu.exec(log)?.[1] ?? Number.NaN);
  const onDisk = size > disk.bytes * 0.9 && size <= disk.bytes;
  check(`its claim lay on CI's disk of ${String(disk.bytes)} bytes`, onDisk, String(size));
  const answered = answers.every(
    (lines, index) => lines > 0 && lines >= (answers[index - 1] ?? first),
  );
  check(
    "prod's stand-in answered each time it was asked, and went on writing to its own file",
    answered && last > first,
    answers.join(),
  );
  const moved = Math.abs(after - before);
  const same = moved < 256 * 2 ** 20;
  check("the server's free space is the same before and after", same, `${String(moved)} bytes`);
  const claims = () => kubectl(vm, '--namespace', ci, 'get', 'pvc', '-o', 'name');
  check('the claim goes with its workflow', await until(180, () => claims() === ''));
}

/**
 * Runs this role from the controller image, with the VM given the label ci or not, as a changed
 * line of the inventory and a converge would: CI's disk is made, or taken away.
 */
export function placeCiDisk(
  vm: string,
  image: string,
  placement: Placement,
  label: 'labelled' | 'unlabelled',
): void {
  if (!image || image.startsWith('-')) throw new Error('name the controller image');
  if (!Bun.which('docker')) throw new Error('Docker is required to run the controller image');
  const vms = join(Bun.env['XDG_CACHE_HOME'] || join(homedir(), '.cache'), 'puni/test-vms');
  const directory = mkdtempSync(join(tmpdir(), 'puni-ci-disk-'));
  try {
    chmodSync(directory, 0o755);
    const play = "- hosts: all\n  become: true\n  roles: ['ci_host']\n";
    writeFileSync(join(directory, 'play.yml'), play, { mode: 0o644 });
    const { prefix, value, namespaceLabel, labels } = placement;
    const vars = {
      ansible_ssh_args: `-F ${join(vms, 'ssh_config')} -o ControlMaster=no -o ControlPath=none`,
      puni_test_machine: true,
      puni_placement: { prefix, value, namespaceLabel, labels, nodes: {} },
      ci_host_test_labels: label === 'labelled' ? [ci] : [],
      ci_host_disk_gib: readCiDisk().bytes / 2 ** 30,
    };
    const child = Bun.spawnSync([
      ...['docker', 'run', '--rm', '--network', 'host', '--workdir', '/work'],
      ...['-v', `${ansible}:/work:ro`, '-v', `${directory}:/puni:ro`, '-v', `${vms}:${vms}:ro`],
      ...['-e', 'ANSIBLE_CONFIG=/work/ansible.cfg', image],
      ...['ansible-playbook', '--inventory', `${vm},`, '/puni/play.yml'],
      ...['--extra-vars', JSON.stringify(vars)],
    ]);
    if (child.exitCode !== 0) {
      const output = `${child.stdout.toString()}${child.stderr.toString()}`.trimEnd();
      const tail = output.split('\n').slice(-12).join('\n');
      throw new Error(`the role ci_host failed (exit ${String(child.exitCode)}):\n${tail}`);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/**
 * With the label ci taken off the VM already, runs this role as a converge would, and CI's disk
 * and a file written on it are gone.
 */
export function proveDiskTakenAway(
  vm: string,
  image: string,
  placement: Placement,
  check: Check,
): void {
  const disk = readCiDisk();
  const stray = `${disk.path}/written-by-the-scenario`;
  onVm(vm, ['bash', '-c', 'echo held > "$1"', 'write', stray]);
  placeCiDisk(vm, image, placement, 'unlabelled');
  const left = testVmRoot(vm, [
    ...['bash', '-c', 'test -e "$1" || test -e "$2" || findmnt --mountpoint "$3" >/dev/null'],
    ...['disk', disk.image, stray, disk.path],
  ]);
  check(
    "with the label ci off the server, CI's disk and what is on it are gone",
    left.exitCode !== 0,
  );
}
