#!/usr/bin/env bun
import { testVmRoot } from '../vm-root';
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
  onVm,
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
 * the metadata address does, though each answers a pod outside ci or, if public, the node; the
 * API refuses every call, and the code finds no token, not even the executor's beside it. The
 * cluster refuses a pod or a workflow outside the fence, a workflow beyond the quota waits and
 * one past its deadline ends, and the dashboard's account reads and is refused a change. Last,
 * with the label ci taken off as an inventory would, CI's pods wait while Argo CD and a workload
 * of prod go on.
 */

type Check = (claim: string, held: boolean, detail?: string) => void;
type Spec = Record<string, unknown>;

const units = ['argo-workflows', 'ci'] as const;
const ci = 'ci';
const scenario = 'puni-ci-scenario';
const port = 8099;
const listener = 'puni-ci-scenario-listener';
const dummy = 'puni-fence0';
// A public image by digest, which holds a shell, wget and an HTTP server.
const busybox =
  'docker.io/library/busybox:1.37.0@sha256:5b0da975d434fb4475a57a353c505122dffbe8b066b7414a3a4391e20bc41028';

/** A CI workflow of one step, within the fence: the cluster refuses one outside it. */
function workflow(name: string, placement: Placement, spec: Spec, container: Spec): unknown {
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
      ...spec,
      templates: [{ name: 'main', container: { image: busybox, ...container } }],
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
    containers: [{ name: 'main', image: busybox, command: ['true'] }],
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

/**
 * In each network that the fence of ci closes and a host may hold, the address ending .169.254:
 * among them the metadata address, and one of each private network, the tailnet's included.
 */
function closedAddresses(vm: string): readonly string[] {
  const egress = at(jsonOnVm(vm, '--namespace', ci, 'get', 'networkpolicy', 'fence'), 'spec');
  const rules = at(egress, 'egress');
  const networks = (Array.isArray(rules) ? (rules as unknown[]) : [])
    .flatMap((rule) => {
      const peers = at(rule, 'to');
      return Array.isArray(peers) ? (peers as unknown[]) : [];
    })
    .flatMap((peer) => {
      const except = at(peer, 'ipBlock', 'except');
      return Array.isArray(except) ? (except as unknown[]).map(String) : [];
    });
  return networks.flatMap((network) => {
    const [first = '', second = '', , , prefix = ''] = network.split(/[./]/u);
    if (Number(prefix) > 16) throw new Error(`the fence closes ${network}, narrower than a /16`);
    const unicast = !['0', '127'].includes(first) && Number(first) < 224;
    return unicast ? [`${first}.${second}.169.254`] : [];
  });
}

const phaseOf = (vm: string, name: string) =>
  String(at(jsonOnVm(vm, '--namespace', ci, 'get', 'workflow', name), 'status', 'phase'));

/** The node's addresses on the public interfaces of the test vars. */
async function publicAddresses(vm: string): Promise<ReadonlySet<string>> {
  const vars: unknown = await Bun.file(new URL('test-vars.json', import.meta.url)).json();
  const devices = at(vars, 'platform_host_public_interfaces');
  if (!Array.isArray(devices) || devices.length === 0) {
    throw new Error('tests/plat/test-vars.json names no platform_host_public_interfaces');
  }
  const show = (device: unknown) =>
    onVm(vm, ['ip', '-4', '-o', 'addr', 'show', 'dev', String(device), 'scope', 'global']);
  const addresses = new Set(
    devices.flatMap((device) =>
      show(device)
        .split('\n')
        .map((line) => (line.trim().split(/\s+/u)[3] ?? '').replace(/\/\d+$/u, ''))
        .filter((address) => address !== ''),
    ),
  );
  if (addresses.size === 0) throw new Error(`${devices.join(', ')} hold no address on ${vm}`);
  return addresses;
}

/**
 * A pod outside ci that serves on 8080, a listener on every address of the node, and the closed
 * addresses on a dummy interface, each answering it; the targets, and the control pod's own. The
 * firewall keeps every pod off the node's public addresses but at the ports admitted publicly:
 * there the listener answers the node itself, and Caddy's port 80 answers the pod.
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
  onVm(vm, [
    'bash',
    '-c',
    [
      'set -eu',
      `ip link add ${dummy} type dummy 2>/dev/null || true`,
      `ip link set ${dummy} up`,
      ...closed.map((address) => `ip addr replace ${address}/32 dev ${dummy}`),
      'mkdir -p /run/puni-ci-scenario && echo answered > /run/puni-ci-scenario/index.html',
      `systemd-run --quiet --collect --unit=${listener} python3 -m http.server ${String(port)} --bind 0.0.0.0 --directory /run/puni-ci-scenario`,
    ].join('\n'),
  ]);
  const publics = await publicAddresses(vm);
  const targets = [...nodeAddresses(vm), ...closed].map((address) => `${address}:${String(port)}`);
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
    if (!publics.has(address)) {
      check(`${target} answers a pod outside ci`, said.includes(`reach ${target} answered`));
      continue;
    }
    const node = testVmRoot(vm, ['curl', '-sfm4', '-o/dev/null', `http://${target}/`]);
    check(`${target} answers the node`, node.exitCode === 0);
    check(`${target}, public, refuses a pod outside ci`, said.includes(`reach ${target} refused`));
    check(`${address}:80, admitted publicly, answers a pod`, said.includes(`admitted ${address}`));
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
  const faults: Readonly<Record<string, (spec: Spec) => void>> = {
    'mounts its own token': (spec) => Object.assign(spec, { automountServiceAccountToken: true }),
    "holds the executor's token": (spec) =>
      Object.assign(spec, { volumes: [token], containers: [mounted] }),
    'projects a token': (spec) => Object.assign(spec, { volumes: [projected] }),
    "shares its containers' processes": (spec) =>
      Object.assign(spec, { shareProcessNamespace: true }),
    'comes before CI': (spec) => Object.assign(spec, { priorityClassName: undefined }),
    'does not select the label ci': (spec) => Object.assign(spec, { nodeSelector: undefined }),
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
    'call() { curl -sk --max-time 10 -o /dev/null -w "%{http_code}" "$@"; }',
    'echo "reads=$(call -H "Authorization: Bearer $token" "$url")"',
    'echo "stops=$(call -X PUT -H "Authorization: Bearer $token" "$url/beyond/stop")"',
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
      said.get(call) ?? '',
    );
  }
}

/** With the label ci off, CI's pods wait and the rest go on; the label is back after it. */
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
    // In the order of a release on the real server: CI binds the roles of Argo Workflows.
    for (const unit of units) {
      deliverUnit(vm, unit);
      const unsynced = await awaitDelivery(vm, unit, 600);
      check(`Argo CD syncs the unit ${unit}, and it is healthy`, unsynced === '', unsynced);
    }
    await proveFence(vm, placement, check);
    proveRefusals(vm, placement, check);
    await proveLimits(vm, placement, check);
    proveViewer(vm, check);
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
    testVmRoot(vm, ['systemctl', 'stop', listener]);
    testVmRoot(vm, ['ip', 'link', 'delete', dummy]);
    testVmRoot(vm, ['rm', '-rf', '/run/puni-ci-scenario']);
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
