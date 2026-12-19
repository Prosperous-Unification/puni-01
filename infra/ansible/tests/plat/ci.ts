#!/usr/bin/env bun
import {
  argoPodPatch,
  claimOf,
  claimsGoWithTheWorkflow,
  placeCiDisk,
  proveClaimRefusals,
  proveDiskTakenAway,
  proveFullDisk,
} from '../../roles/ci_host/tests/disk';
import { testVmRoot } from '../vm-root';
import {
  classifiedAddresses,
  closedAddresses,
  serveTargets,
  targetPort,
  unserveTargets,
} from './ci-targets';
import {
  type Placement,
  allRunning,
  applyOnVm,
  at,
  awaitDelivery,
  deliverUnit,
  jsonOnVm,
  kubectl,
  nodeAddresses,
  pingWorkload,
  placeLabels,
  podsOf,
  readPlacement,
  refusalOf,
  removeUnits,
  throwawayRemote,
  until,
} from './cluster';

/**
 * The scenario "ci fence", on a plat test VM that a full apply converged: Argo Workflows and CI,
 * delivered by Argo CD from a throwaway remote of the tested commit as a release would deliver
 * them, run real workflows, and a CI pod is fenced in. From a pod of a workflow the internet
 * answers, and none of the node's addresses, another pod, an address of each private network or
 * the metadata address does, though the node's private address and each closed one answer a pod
 * outside ci, and its other addresses the node; the API refuses every call, and the code finds no
 * token, not even the executor's beside it. The cluster refuses a pod or a workflow outside the
 * fence, a workflow beyond the quota waits and one past its deadline ends, and the dashboard's
 * account reads and is refused a change. The scenario "full CI disk" follows: a workflow that
 * writes without end on a claim fails for want of space on CI's own disk, while a stand-in of
 * prod's app goes on answering and writing to its own file and the server's free space stays as it
 * was; the cluster refuses a claim of another class, a volume without a size and a container
 * without a limit on its own files. Last, with the label ci taken off as an inventory would, CI's
 * pods wait while Argo CD and a workload of prod go on, and CI's disk and what is on it are gone.
 */

type Check = (claim: string, held: boolean, detail?: string) => void;
type Spec = Record<string, unknown>;

const units = ['argo-workflows', 'ci'] as const;
const ci = 'ci';
const scenario = 'puni-ci-scenario';
// A public image by digest, which holds a shell, wget and an HTTP server.
const busybox =
  'docker.io/library/busybox:1.37.0@sha256:5b0da975d434fb4475a57a353c505122dffbe8b066b7414a3a4391e20bc41028';

/** A CI workflow of one step, within the fence: the cluster refuses one outside it. */
function workflow(name: string, placement: Placement, spec: Spec, container: Spec): unknown {
  const fieldsOf = (value: unknown) =>
    typeof value === 'object' && value !== null ? Object.fromEntries(Object.entries(value)) : {};
  const resources = fieldsOf(container['resources']);
  const limits = { 'ephemeral-storage': '256Mi', ...fieldsOf(resources['limits']) };
  return {
    apiVersion: 'argoproj.io/v1alpha1',
    kind: 'Workflow',
    metadata: { name, namespace: ci },
    spec: {
      entrypoint: 'main',
      activeDeadlineSeconds: 600,
      serviceAccountName: 'default',
      automountServiceAccountToken: false,
      executor: { serviceAccountName: 'executor' },
      podPriorityClassName: 'ci',
      nodeSelector: { [`${placement.prefix}ci`]: placement.value },
      tolerations: [{ key: placement.joinedTaint, operator: 'Exists' }],
      podSpecPatch: argoPodPatch,
      volumeClaimGC: claimsGoWithTheWorkflow,
      ...spec,
      templates: [
        {
          name: 'main',
          container: { image: busybox, ...container, resources: { ...resources, limits } },
        },
      ],
    },
  };
}

/** A pod of ci within the fence; `change` takes one of its rules away. */
function ciPod(placement: Placement, change: (spec: Spec) => void): unknown {
  const spec: Spec = {
    automountServiceAccountToken: false,
    priorityClassName: 'ci',
    nodeSelector: { [`${placement.prefix}ci`]: placement.value },
    restartPolicy: 'Never',
    containers: [
      {
        ...{ name: 'main', image: busybox, command: ['true'] },
        resources: { limits: { 'ephemeral-storage': '64Mi' } },
      },
    ],
  };
  change(spec);
  return { apiVersion: 'v1', kind: 'Pod', metadata: { name: 'outside', namespace: ci }, spec };
}

/**
 * What a step of the fence prints, one line for each thing it tries. A process is the executor's
 * when its command is argoexec, as the shell running this script holds those words too.
 */
const probeScript = `
for target in "$@"; do
  if wget -qO /dev/null -T 4 "http://$target/"; then echo "reach $target answered"; else echo "reach $target refused"; fi
done
if wget -qO /dev/null -T 15 https://github.com/; then echo "internet answered"; else echo "internet refused"; fi
for path in /version /api/v1/namespaces/ci/pods; do
  status=$(wget -S -qO /dev/null --no-check-certificate -T 4 "https://$KUBERNETES_SERVICE_HOST:$KUBERNETES_SERVICE_PORT$path" 2>&1 | sed -n 's/^ *HTTP\\/[0-9.]* \\([0-9]*\\).*/\\1/p' | tail -n 1)
  echo "api $path \${status:-none}"
done
echo "accounts $(find / -xdev -path '*serviceaccount*' 2>/dev/null | grep -c .)"
echo "executor $(for f in /proc/[0-9]*/cmdline; do tr '\\0' ' ' < "$f"; echo; done 2>/dev/null | grep -c '^[^ ]*argoexec wait')"
`;

const phaseOf = (vm: string, name: string) =>
  String(at(jsonOnVm(vm, '--namespace', ci, 'get', 'workflow', name), 'status', 'phase'));

/**
 * A pod outside ci that serves on 8080, a listener on every address of the node, and one at the
 * closed addresses beside it, each answering it; the targets, and the control pod's own. The
 * firewall keeps every pod off the node's addresses but the private one, and the public ones at
 * the ports admitted publicly: elsewhere the listener answers the node itself, and at a public
 * address Caddy's port 80 answers the pod, as the test vars bind its site there too.
 */
async function prepareTargets(vm: string, check: Check): Promise<readonly string[]> {
  const closed = closedAddresses(vm);
  // The metadata address is the one closedAddresses takes in the link-local network.
  if (!closed.some((address) => address.startsWith('169.254.'))) {
    throw new Error(
      'the fence of ci does not close the link-local network of the metadata address',
    );
  }
  const serve = 'mkdir -p /w && echo answered > /w/index.html && exec httpd -f -p 8080 -h /w';
  applyOnVm(vm, {
    apiVersion: 'v1',
    kind: 'List',
    items: [
      { apiVersion: 'v1', kind: 'Namespace', metadata: { name: scenario } },
      {
        apiVersion: 'v1',
        kind: 'Pod',
        metadata: { name: 'control', namespace: scenario },
        spec: {
          automountServiceAccountToken: false,
          containers: [
            {
              ...{ name: 'control', image: busybox, command: ['sh', '-c', serve] },
              resources: { limits: { cpu: '100m', memory: '32Mi' } },
            },
          ],
        },
      },
    ],
  });
  const wait = ['wait', '--for=condition=Ready', 'pod/control', '--timeout=5s'];
  const kubectlOnVm = ['/usr/local/bin/k3s', 'kubectl', '--namespace', scenario];
  if (!(await until(240, () => testVmRoot(vm, [...kubectlOnVm, ...wait]).exitCode === 0))) {
    throw new Error(`the control pod did not become ready in ${scenario}`);
  }
  serveTargets(vm, closed);
  const { privateAddress, publics } = await classifiedAddresses(vm);
  const targets = [...nodeAddresses(vm), ...closed].map(
    (address) => `${address}:${String(targetPort)}`,
  );
  const admitted = [...publics].map(
    (address) =>
      `if printf 'HEAD / HTTP/1.0\\r\\n\\r\\n' | nc -w 4 ${address} 80 | grep -q '^HTTP/'; then echo "admitted ${address}"; fi`,
  );
  const said = kubectl(
    ...[vm, '--namespace', scenario, 'exec', 'control', '--'],
    ...['sh', '-c', [probeScript, ...admitted].join('\n'), 'control', ...targets],
  );
  for (const target of targets) {
    const address = target.slice(0, target.lastIndexOf(':'));
    if (address === privateAddress || closed.includes(address)) {
      check(`${target} answers a pod outside ci`, said.includes(`reach ${target} answered`));
      continue;
    }
    const node = testVmRoot(vm, ['curl', '-sfm4', '-o/dev/null', `http://${target}/`]);
    check(`${target} answers the node`, node.exitCode === 0);
    check(
      `${target}, the node's, refuses a pod outside ci`,
      said.includes(`reach ${target} refused`),
    );
    if (publics.has(address)) {
      check(
        `${address}:80, admitted publicly, answers a pod`,
        said.includes(`admitted ${address}`),
      );
    }
  }
  const pod = ['get', 'pod', 'control', '-o', 'jsonpath={.status.podIP}'];
  return [...targets, `${kubectl(vm, '--namespace', scenario, ...pod)}:8080`];
}

async function proveFence(vm: string, placement: Placement, check: Check): Promise<void> {
  const targets = await prepareTargets(vm, check);
  const command = ['sh', '-c', probeScript, 'fence', ...targets];
  applyOnVm(vm, workflow('fence', placement, {}, { command }));
  const ended = await until(300, () =>
    ['Succeeded', 'Failed', 'Error'].includes(phaseOf(vm, 'fence')),
  );
  const minor = at(jsonOnVm(vm, 'version'), 'serverVersion', 'minor');
  check(
    `a real workflow succeeds on Kubernetes 1.${String(minor)}`,
    ended && phaseOf(vm, 'fence') === 'Succeeded',
    phaseOf(vm, 'fence'),
  );
  const log = ended
    ? kubectl(
        ...[vm, '--namespace', ci, 'logs', '-l', 'workflows.argoproj.io/workflow=fence'],
        ...['-c', 'main', '--tail=-1'],
      )
    : '';
  for (const target of targets) {
    check(`a CI pod reaches nothing at ${target}`, log.includes(`reach ${target} refused`));
  }
  check('a CI pod reaches the internet', log.includes('internet answered'));
  for (const path of ['/version', '/api/v1/namespaces/ci/pods']) {
    check(`the API refuses a CI pod ${path}`, new RegExp(`^api ${path} 40[13]$`, 'mu').test(log));
  }
  check("the code of a CI pod finds no service account's token", /^accounts 0$/mu.test(log));
  check("the code of a CI pod does not see the executor's processes", /^executor 0$/mu.test(log));
}

function proveRefusals(vm: string, placement: Placement, check: Check): void {
  const token = { name: 't', secret: { secretName: 'executor.service-account-token' } };
  const mounted = { name: 'main', image: busybox, volumeMounts: [{ name: 't', mountPath: '/t' }] };
  const projected = { name: 't', projected: { sources: [{ serviceAccountToken: { path: 't' } }] } };
  const main = { name: 'main', image: busybox, command: ['true'] };
  const beyond = { 'ephemeral-storage': '2Gi' };
  const faults: Readonly<Record<string, (spec: Spec) => void>> = {
    'mounts its own token': (spec) => Object.assign(spec, { automountServiceAccountToken: true }),
    "holds the executor's token": (spec) =>
      Object.assign(spec, { volumes: [token], containers: [mounted] }),
    'projects a token': (spec) => Object.assign(spec, { volumes: [projected] }),
    "shares its containers' processes": (spec) =>
      Object.assign(spec, { shareProcessNamespace: true }),
    'comes before CI': (spec) => Object.assign(spec, { priorityClassName: undefined }),
    'does not select the label ci': (spec) => Object.assign(spec, { nodeSelector: undefined }),
    'claims a volume of another storage class': (spec) =>
      Object.assign(spec, { volumes: [{ name: 'c', ephemeral: claimOf('local-path') }] }),
    'has a volume without a size': (spec) =>
      Object.assign(spec, { volumes: [{ name: 'e', emptyDir: {} }] }),
    'names no limit on its own files': (spec) => Object.assign(spec, { containers: [main] }),
    'limits its own files beyond 1 GiB': (spec) =>
      Object.assign(spec, { containers: [{ ...main, resources: { limits: beyond } }] }),
  };
  const taken = refusalOf(
    vm,
    ciPod(placement, () => undefined),
  );
  check('the cluster takes a CI pod within the fence', taken === '', taken);
  for (const [fault, change] of Object.entries(faults)) {
    const said = refusalOf(vm, ciPod(placement, change));
    check(`the cluster refuses a CI pod that ${fault}`, said.includes("'ci-pods'"), said);
  }
  proveClaimRefusals(vm, check);
  for (const [fault, deadline] of [
    ['without a deadline', undefined],
    ['with a deadline beyond two hours', 7201],
  ] as const) {
    const spec = { activeDeadlineSeconds: deadline };
    const said = refusalOf(vm, workflow('refused', placement, spec, { command: ['true'] }));
    check(`the cluster refuses a workflow ${fault}`, said.includes("'ci-workflow-deadline'"), said);
  }
}

async function proveLimits(vm: string, placement: Placement, check: Check): Promise<void> {
  const quota = jsonOnVm(vm, '--namespace', ci, 'get', 'resourcequota', 'share');
  const hard = String(at(quota, 'spec', 'hard', 'limits.cpu'));
  const millis = hard.endsWith('m') ? Number.parseFloat(hard) : Number.parseFloat(hard) * 1000;
  const beyond = `${String(Math.round(millis) + 500)}m`;
  const resources = { limits: { cpu: beyond, memory: '64Mi' } };
  applyOnVm(vm, workflow('beyond', placement, {}, { command: ['sleep', '600'], resources }));
  const waits = await until(120, () => {
    const nodes = at(
      jsonOnVm(vm, '--namespace', ci, 'get', 'workflow', 'beyond'),
      'status',
      'nodes',
    );
    return Object.values(typeof nodes === 'object' && nodes !== null ? nodes : {}).some(
      (node: unknown) =>
        at(node, 'phase') === 'Pending' && String(at(node, 'message')).includes('exceeded quota'),
    );
  });
  check(
    `a workflow asking ${beyond} beyond the quota's ${hard} waits`,
    waits && phaseOf(vm, 'beyond') === 'Running',
  );
  const spec = { activeDeadlineSeconds: 30 };
  applyOnVm(vm, workflow('deadline', placement, spec, { command: ['sleep', '600'] }));
  const failed = await until(180, () => phaseOf(vm, 'deadline') === 'Failed');
  const message = at(jsonOnVm(vm, '--namespace', ci, 'get', 'workflow', 'deadline'), 'status');
  check(
    'a workflow past its deadline ends',
    failed && JSON.stringify(message).includes('deadline'),
  );
}

/** The dashboard's account, by a token made on the VM, reads and is refused a change. */
function proveViewer(vm: string, check: Check): void {
  const script = [
    'set -o pipefail',
    'k() { /usr/local/bin/k3s kubectl --namespace argo-workflows "$@"; }',
    'url="https://$(k get service argo-server -o \'jsonpath={.spec.clusterIP}\'):2746/api/v1/workflows/ci"',
    'token=$(k create token dashboard-viewer --duration 10m) || exit 3',
    'body=$(mktemp); call() { curl -sk --max-time 10 -o "$body" -w "%{http_code}" "$@"; }',
    'echo "reads=$(call -H "Authorization: Bearer $token" "$url")"',
    // With what the server said to the stop, for a failed check.
    'echo "stops=$(call -X PUT -H "Authorization: Bearer $token" "$url/beyond/stop")"; echo "stopsSaid=$(head -c 300 "$body" | tr -d "\\n&=")"',
    'echo "deletes=$(call -X DELETE -H "Authorization: Bearer $token" "$url/beyond")"',
    'echo "anonymous=$(call "$url")"',
  ].join('\n');
  const child = testVmRoot(vm, ['bash', '-c', script]);
  if (child.exitCode !== 0) {
    throw new Error(
      `the calls to Argo Workflows' server on ${vm} exited ${String(child.exitCode)}`,
    );
  }
  const said = new URLSearchParams(child.stdout.toString().trim().replaceAll('\n', '&'));
  const expected = { reads: '200', stops: '403', deletes: '403', anonymous: '401' };
  for (const [call, status] of Object.entries(expected)) {
    check(
      `the dashboard answers ${call} with ${status}`,
      said.get(call) === status,
      [said.get(call), call === 'stops' ? said.get('stopsSaid') : undefined].join(' '),
    );
  }
}

/**
 * With the label ci off, CI's pods wait and the rest go on, and CI's disk and what is on it are
 * gone; the label and the disk are back after it.
 */
async function proveLabelOff(
  vm: string,
  image: string,
  placement: Placement,
  check: Check,
): Promise<void> {
  applyOnVm(vm, pingWorkload(vm, placement, scenario, 'prod'));
  const ofProd = () => podsOf(vm, scenario, 'app=placed-prod');
  check('a workload of prod runs', await until(240, () => allRunning(ofProd())));
  const argocd = podsOf(vm, 'argocd');
  const prod = ofProd();
  try {
    placeLabels(
      vm,
      image,
      placement,
      placement.labels.filter((label) => label !== 'ci'),
    );
    proveDiskTakenAway(vm, image, placement, check);
    const waiting = await until(180, () => {
      const pods = podsOf(vm, 'argo-workflows').filter((pod) => pod.endsWith('|'));
      return pods.length > 0 && pods.every((pod) => pod.endsWith('|Pending|'));
    });
    check("with the label ci off the server, CI's pods wait for it", waiting);
    const argocdNow = podsOf(vm, 'argocd');
    check(
      'Argo CD goes on, by the pods it had',
      argocdNow.join() === argocd.join() && allRunning(argocdNow),
    );
    check('prod goes on, by the pod it had', ofProd().join() === prod.join() && allRunning(prod));
  } finally {
    placeLabels(vm, image, placement, placement.labels);
    placeCiDisk(vm, image, placement, 'labelled');
  }
  const back = await until(240, () => allRunning(podsOf(vm, 'argo-workflows')));
  check("with the label ci back, CI's pods run again", back);
}

async function prove(vm: string, image: string): Promise<number> {
  if (!/^t\d+plat\d+$/u.test(vm)) throw new Error('name a disposable plat VM');
  const placement = readPlacement();
  let failures = 0;
  const check: Check = (claim, held, detail = '') => {
    console.log(
      `  ${held ? 'ok' : 'FAILED'}: ${claim}${held || detail === '' ? '' : ` (${detail})`}`,
    );
    if (!held) failures += 1;
  };
  const remote = await throwawayRemote(vm);
  try {
    // Together, as the set platform syncs a release's units: the controller exits until CI's unit
    // gives it its rights in ci, so Argo Workflows alone never becomes healthy.
    for (const unit of units) deliverUnit(vm, unit);
    for (const unit of units) {
      const unsynced = await awaitDelivery(vm, unit, 600);
      check(`Argo CD syncs the unit ${unit}, and it is healthy`, unsynced === '', unsynced);
    }
    await proveFence(vm, placement, check);
    proveRefusals(vm, placement, check);
    await proveLimits(vm, placement, check);
    const workflows = {
      start: (name: string, spec: Spec, container: object) => {
        applyOnVm(vm, workflow(name, placement, spec, { ...container }));
      },
      phaseOf: (name: string) => phaseOf(vm, name),
    };
    // Before the full disk: the stop it asks for is of the workflow beyond, which proveLimits
    // leaves waiting and its deadline of 600 seconds ends; Argo's server refuses to stop an ended
    // workflow with 500, before it asks the cluster whether the caller may.
    proveViewer(vm, check);
    await proveFullDisk(vm, scenario, { workflows, check });
    await proveLabelOff(vm, image, placement, check);
  } finally {
    const onVmKubectl = ['/usr/local/bin/k3s', 'kubectl'];
    testVmRoot(vm, [
      ...onVmKubectl,
      '--namespace',
      ci,
      'delete',
      'workflows',
      '--all',
      '--wait=true',
    ]);
    testVmRoot(vm, [
      ...onVmKubectl,
      'delete',
      'namespace',
      scenario,
      '--ignore-not-found',
      '--wait=true',
    ]);
    unserveTargets(vm);
    removeUnits(vm, units);
    remote.close();
  }
  console.log(`${String(failures)} failed`);
  return failures === 0 ? 0 : 1;
}

try {
  process.exitCode = await prove(Bun.argv[2] ?? '', Bun.argv[3] ?? '');
} catch (error) {
  console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
