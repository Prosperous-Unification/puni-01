#!/usr/bin/env bun
import { testVmRoot } from '../vm-root';
import {
  type Placement,
  applyOnVm,
  at,
  awaitDelivery,
  clusterDirectory,
  deliverUnit,
  jsonOnVm,
  kubectl,
  onVm,
  readPlacement,
  refusalOf,
  removeUnits,
  scenarioApplication,
  throwawayRemote,
  until,
} from './cluster';

/**
 * The scenario "environments", on a plat test VM that a full apply converged: the environments
 * unit, delivered by Argo CD from a throwaway remote of the tested commit as a release would
 * deliver it, with the namespaces of the stand-in app of infra/cluster/fixtures, which its accounts
 * delivery then run in each environment. From dev0 the cluster itself refuses each fault of an
 * unjudged unit, and takes it with the rule that refused it removed: a policy's binding, or the
 * account, as the cluster's admin is not held by it. A pod of one environment reaches the app of
 * none, its own neither, while the server itself and Traefik on its network reach each; the
 * internet answers it.
 */

type Check = (claim: string, held: boolean, detail?: string) => void;
type Spec = Record<string, unknown>;

const environments = ['dev0', 'stag', 'prod'] as const;
type Environment = (typeof environments)[number];
const app = 'stand-in';
const namespaceOf = (environment: Environment) => `${app}-${environment}`;
const accountOf = (environment: Environment) =>
  `system:serviceaccount:${namespaceOf(environment)}:delivery`;
const units = {
  environments: 'infra/cluster/platform/environments',
  'environments-stand-in': 'infra/cluster/fixtures/platform/environments/stand-in',
} as const;
// A public image by digest, which holds a shell and wget.
const busybox =
  'docker.io/library/busybox:1.37.0@sha256:5b0da975d434fb4475a57a353c505122dffbe8b066b7414a3a4391e20bc41028';
const restricted = {
  pod: { runAsNonRoot: true, runAsUser: 1000, seccompProfile: { type: 'RuntimeDefault' } },
  container: { allowPrivilegeEscalation: false, capabilities: { drop: ['ALL'] } },
};

/** An object named refused, of `kind`, in dev0's namespace or `namespace`, with `rest`. */
function refusedObject(kind: string, rest: Spec, namespace = namespaceOf('dev0')): Spec {
  const apiVersion = { Deployment: 'apps/v1', Ingress: 'networking.k8s.io/v1' }[kind] ?? 'v1';
  return { apiVersion, kind, metadata: { name: 'refused', namespace }, ...rest };
}

/** A Deployment of dev0 that keeps every rule but what `pod` and `image` change. */
function deploymentOfDev0(placement: Placement, pod: Spec, image = busybox): Spec {
  const labels = { app: 'refused' };
  const container = { name: 'main', image, command: ['sleep', '60'] };
  const spec = {
    automountServiceAccountToken: false,
    nodeSelector: { [`${placement.prefix}dev0`]: placement.value },
    tolerations: [{ key: placement.joinedTaint, operator: 'Exists' }],
    securityContext: restricted.pod,
    containers: [
      {
        ...container,
        resources: { limits: { cpu: '50m', memory: '32Mi' } },
        securityContext: restricted.container,
      },
    ],
    ...pod,
  };
  const template = { metadata: { labels }, spec };
  return refusedObject('Deployment', { spec: { selector: { matchLabels: labels }, template } });
}

/** An Ingress of dev0 with one rule, for `host` or, without it, for every host. */
function ingressOfDev0(host?: string): Spec {
  const backend = { service: { name: app, port: { name: 'http' } } };
  const http = { paths: [{ path: '/', pathType: 'Prefix', backend }] };
  return refusedObject('Ingress', { spec: { rules: [{ ...(host ? { host } : {}), http }] } });
}

/**
 * What refuses a fault: a policy of the unit, by its name, or the account delivery, which may make
 * an app's kinds in its own namespace alone.
 */
type Rule = { readonly policy: string } | { readonly account: true };

interface Fault {
  readonly claim: string;
  readonly object: Spec;
  readonly rule: Rule;
  /**
   * Made as the cluster's admin, as dev0's account is refused before the policy is asked: the
   * policy refuses it to whoever asks.
   */
  readonly madeBy?: 'admin';
}

function faultsOfDev0(placement: Placement): readonly Fault[] {
  const account = { account: true } as const;
  const [pods, routes] = [{ policy: 'app-pods' }, { policy: 'app-routes' }];
  const services = { policy: 'app-services' };
  const service = (spec: Spec) =>
    refusedObject('Service', { spec: { ports: [{ port: 80 }], ...spec } });
  const claim = { accessModes: ['ReadWriteOnce'], resources: { requests: { storage: '1Gi' } } };
  const otherLabel = { [`${placement.prefix}prod`]: placement.value };
  return [
    {
      claim: 'a kind of the whole cluster',
      object: {
        ...refusedObject('ClusterRole', { rules: [] }),
        apiVersion: 'rbac.authorization.k8s.io/v1',
      },
      rule: account,
    },
    {
      claim: "another environment's namespace",
      object: refusedObject('ConfigMap', {}, namespaceOf('prod')),
      rule: account,
    },
    {
      claim: 'an image by tag',
      object: deploymentOfDev0(placement, {}, 'docker.io/library/busybox:1.37.0'),
      rule: pods,
    },
    {
      claim: 'an image from another registry',
      object: deploymentOfDev0(placement, {}, `quay.io/puni/refused@sha256:${'a'.repeat(64)}`),
      rule: pods,
    },
    { claim: 'a NodePort', object: service({ type: 'NodePort' }), rule: services },
    {
      claim: 'a Service with external addresses',
      object: service({ externalIPs: ['192.0.2.10'] }),
      rule: services,
    },
    {
      claim: 'a claim',
      object: refusedObject('PersistentVolumeClaim', { spec: claim }),
      rule: account,
    },
    {
      claim: "a route for prod's host",
      object: ingressOfDev0(`${app}.prod.internal`),
      rule: routes,
    },
    { claim: 'a route without a host', object: ingressOfDev0(), rule: routes },
    {
      claim: "Traefik's own route kinds",
      object: {
        ...refusedObject('IngressRoute', { spec: { entryPoints: ['web'], routes: [] } }),
        apiVersion: 'traefik.io/v1alpha1',
      },
      rule: { policy: 'app-route-kinds' },
      madeBy: 'admin',
    },
    {
      claim: "prod's priority class",
      object: deploymentOfDev0(placement, { priorityClassName: 'prod' }),
      rule: pods,
    },
    {
      claim: "a pod that does not select dev0's label",
      object: deploymentOfDev0(placement, { nodeSelector: otherLabel }),
      rule: pods,
    },
  ];
}

/** Stops Argo CD syncing the scenario's Application of the environments unit by itself. */
function pauseEnvironmentsSync(vm: string): void {
  patchEnvironmentsSync(vm, { automated: null });
}

/** Lets Argo CD sync the scenario's Application of the environments unit again, as the set does. */
function resumeEnvironmentsSync(vm: string): void {
  const set = jsonOnVm(vm, '--namespace', 'argocd', 'get', 'applicationset', 'platform');
  patchEnvironmentsSync(vm, at(set, 'spec', 'template', 'spec', 'syncPolicy'));
}

function patchEnvironmentsSync(vm: string, syncPolicy: unknown): void {
  kubectl(
    ...[vm, '--namespace', 'argocd', 'patch', 'application', scenarioApplication('environments')],
    ...['--type', 'merge', '--patch', JSON.stringify({ spec: { syncPolicy } })],
  );
}

/**
 * Each fault is refused as dev0's account delivery makes it, or as anyone does, and taken with the
 * rule that refused it removed: the policy's binding taken away, while Argo CD does not put it
 * back, or the account left out. The cluster's admission takes a removed binding in after a
 * moment, so each is asked again until then.
 */
async function proveRefusals(vm: string, placement: Placement, check: Check): Promise<void> {
  const faults = faultsOfDev0(placement);
  const allowed = deploymentOfDev0(placement, {});
  const taken = refusalOf(vm, allowed, accountOf('dev0'));
  check("the cluster takes an app's Deployment within the rules, from dev0", taken === '', taken);
  const makerOf = ({ madeBy }: Fault) => (madeBy === 'admin' ? '' : accountOf('dev0'));
  for (const fault of faults) {
    const { claim, object, rule } = fault;
    const said = refusalOf(vm, object, makerOf(fault));
    const by = 'policy' in rule ? `'${rule.policy}'` : 'forbidden';
    const asker = fault.madeBy === 'admin' ? 'whoever asks' : 'from dev0';
    check(`${asker}, the cluster refuses ${claim}`, said.includes(by), said);
    if ('account' in rule) {
      const admitted = refusalOf(vm, object);
      check(`without dev0's account the cluster takes ${claim}`, admitted === '', admitted);
    }
  }
  pauseEnvironmentsSync(vm);
  try {
    const policies = [
      ...new Set(faults.flatMap(({ rule }) => ('policy' in rule ? [rule.policy] : []))),
    ];
    for (const policy of policies) {
      const binding = jsonOnVm(vm, 'get', 'validatingadmissionpolicybinding', policy);
      kubectl(vm, 'delete', 'validatingadmissionpolicybinding', policy, '--wait=true');
      try {
        for (const fault of faults) {
          const { claim, object, rule } = fault;
          if (!('policy' in rule) || rule.policy !== policy) continue;
          let admitted = '';
          await until(30, () => {
            admitted = refusalOf(vm, object, makerOf(fault));
            return admitted === '';
          });
          check(`with ${policy} removed the cluster takes ${claim}`, admitted === '', admitted);
        }
      } finally {
        applyOnVm(vm, {
          apiVersion: at(binding, 'apiVersion'),
          kind: at(binding, 'kind'),
          metadata: { name: policy },
          spec: at(binding, 'spec'),
        });
      }
    }
  } finally {
    resumeEnvironmentsSync(vm);
  }
  const refusesAgain = await until(60, () =>
    faults.every(
      (fault) => 'account' in fault.rule || refusalOf(vm, fault.object, makerOf(fault)) !== '',
    ),
  );
  check('with each binding back, the cluster refuses again', refusesAgain);
}

/**
 * Runs the stand-in app of infra/cluster/fixtures in each environment, each made as its
 * environment's account delivery from the overlay rendered on the VM.
 */
async function runStandIn(vm: string, check: Check): Promise<void> {
  const root = clusterDirectory();
  const tar = Bun.spawnSync(['tar', '-czf', '-', '-C', `${root}/fixtures/apps`, app]);
  if (tar.exitCode !== 0) throw new Error(`tar of the stand-in app exited ${String(tar.exitCode)}`);
  const archive = Buffer.from(tar.stdout).toString('base64');
  for (const environment of environments) {
    onVm(vm, [
      'bash',
      '-c',
      [
        'set -euo pipefail',
        'directory=$(mktemp -d) && trap \'rm -rf "$directory"\' EXIT',
        'printf %s "$1" | base64 -d | tar -xz -C "$directory"',
        '/usr/local/bin/k3s kubectl kustomize "$directory/$2/$3" | /usr/local/bin/k3s kubectl apply --as="$4" -f -',
      ].join('\n'),
      'stand-in',
      archive,
      app,
      environment,
      accountOf(environment),
    ]);
  }
  for (const environment of environments) {
    const runs = await until(240, () => {
      const deployment = jsonOnVm(
        vm,
        '--namespace',
        namespaceOf(environment),
        'get',
        'deployment',
        app,
      );
      return at(deployment, 'status', 'readyReplicas') === 1;
    });
    check(`the stand-in app runs in ${environment}, made as its account delivery`, runs);
  }
}

/** A pod named probe in `namespace`, with a shell and wget, to try what it reaches. */
async function placeProbe(vm: string, namespace: string, spec: Spec): Promise<void> {
  applyOnVm(vm, {
    apiVersion: 'v1',
    kind: 'Pod',
    metadata: { name: 'probe', namespace },
    spec: {
      automountServiceAccountToken: false,
      securityContext: restricted.pod,
      containers: [
        {
          name: 'probe',
          image: busybox,
          command: ['sleep', '3600'],
          resources: { limits: { cpu: '50m', memory: '32Mi' } },
          securityContext: restricted.container,
        },
      ],
      ...spec,
    },
  });
  const wait = ['wait', '--for=condition=Ready', 'pod/probe', '--timeout=5s'];
  const kubectlOnVm = ['/usr/local/bin/k3s', 'kubectl', '--namespace', namespace];
  if (!(await until(240, () => testVmRoot(vm, [...kubectlOnVm, ...wait]).exitCode === 0))) {
    throw new Error(`the probe did not become ready in ${namespace}`);
  }
}

/** What the probe in `namespace` reaches of `targets`, one line for each, and of the internet. */
function reachedFrom(vm: string, namespace: string, targets: readonly string[]): string {
  const script = `
for target in "$@"; do
  if wget -qO /dev/null -T 4 "http://$target/health" 2>/dev/null; then echo "reach $target answered"; else echo "reach $target refused"; fi
done
if wget -qO /dev/null -T 15 https://github.com/ 2>/dev/null; then echo "internet answered"; else echo "internet refused"; fi
`;
  return kubectl(
    ...[vm, '--namespace', namespace, 'exec', 'probe', '--'],
    ...['sh', '-c', script, 'probe', ...targets],
  );
}

/** Traefik's port for Caddy, on the server's loopback, as its entry point web names it. */
function traefikPort(vm: string): string {
  const args = kubectl(
    ...[vm, '--namespace', 'kube-system', 'get', 'deployment', 'traefik'],
    ...['-o', 'jsonpath={.spec.template.spec.containers[0].args}'],
  );
  const port = /--entry[pP]oints\.web\.address=[^"]*?:(\d+)/u.exec(args)?.[1];
  if (port === undefined)
    throw new Error(`Traefik names no address of its entry point web: ${args}`);
  return port;
}

/**
 * From a probe in each environment, the stand-in of every environment, its own too, by its pod
 * and by its service, and the internet; each target answers the server itself, as Traefik runs
 * on its network. From Traefik, each environment's host.
 */
async function proveApart(vm: string, placement: Placement, check: Check): Promise<void> {
  const targets = environments.flatMap((environment) => {
    const namespace = namespaceOf(environment);
    const address = (...args: string[]) => kubectl(vm, '--namespace', namespace, 'get', ...args);
    const pod = address(
      ...['pods', '-l', `app.kubernetes.io/name=${app}`],
      ...['-o', 'jsonpath={.items[0].status.podIP}'],
    );
    const service = address('service', app, '-o', 'jsonpath={.spec.clusterIP}');
    return [`${pod}:3000`, `${service}:80`];
  });
  for (const target of targets) {
    const answer = testVmRoot(vm, [
      'curl',
      '-sf',
      '-m',
      '5',
      '-o',
      '/dev/null',
      `http://${target}/health`,
    ]);
    check(`the server itself reaches ${target}`, answer.exitCode === 0);
  }
  for (const environment of environments) {
    const namespace = namespaceOf(environment);
    await placeProbe(vm, namespace, {
      priorityClassName: environment,
      nodeSelector: { [`${placement.prefix}${environment}`]: placement.value },
      tolerations: [{ key: placement.joinedTaint, operator: 'Exists' }],
    });
    const said = reachedFrom(vm, namespace, targets);
    for (const target of targets) {
      check(
        `a pod of ${environment} reaches nothing at ${target}`,
        said.includes(`reach ${target} refused`),
      );
    }
    check(`a pod of ${environment} reaches the internet`, said.includes('internet answered'));
  }
  const port = traefikPort(vm);
  for (const environment of environments) {
    const host = `${app}.${environment}.internal`;
    const answer = testVmRoot(vm, [
      ...['curl', '-sf', '-m', '10', '-o', '/dev/null', '-H', `Host: ${host}`],
      `http://127.0.0.1:${port}/health`,
    ]);
    check(`Traefik reaches the stand-in of ${environment} by ${host}`, answer.exitCode === 0);
  }
}

/** The namespaces of the apps' environments, by their label. */
function namespacesOfApps(vm: string, placement: Placement): readonly string[] {
  const selector = `${placement.namespaceLabel} in (${environments.join(',')})`;
  return kubectl(
    vm,
    'get',
    'namespaces',
    '-l',
    selector,
    '-o',
    'jsonpath={.items[*].metadata.name}',
  )
    .split(/\s+/u)
    .filter((name) => name !== '');
}

async function prove(vm: string): Promise<number> {
  if (!/^t\d+plat\d+$/u.test(vm)) throw new Error('name a disposable plat VM');
  const placement = readPlacement();
  let failures = 0;
  const check: Check = (claim, held, detail = '') => {
    console.log(
      `  ${held ? 'ok' : 'FAILED'}: ${claim}${held || detail === '' ? '' : ` (${detail})`}`,
    );
    if (!held) failures += 1;
  };
  const before = new Set(namespacesOfApps(vm, placement));
  const remote = await throwawayRemote(vm);
  try {
    // In the order of a release: the unit, then an app's namespaces as the unit makes them.
    for (const [unit, path] of Object.entries(units)) {
      deliverUnit(vm, unit, path);
      const unsynced = await awaitDelivery(vm, unit, 600);
      check(`Argo CD syncs ${path}, and it is healthy`, unsynced === '', unsynced);
    }
    await proveRefusals(vm, placement, check);
    await runStandIn(vm, check);
    await proveApart(vm, placement, check);
  } finally {
    removeUnits(vm, Object.keys(units));
    // Argo CD prunes no namespace of the unit, so the scenario takes those it made away.
    const made = namespacesOfApps(vm, placement).filter((namespace) => !before.has(namespace));
    if (made.length > 0) {
      testVmRoot(vm, [
        ...['/usr/local/bin/k3s', 'kubectl', 'delete', 'namespace', ...made],
        ...['--ignore-not-found', '--wait=true'],
      ]);
    }
    remote.close();
  }
  console.log(`${String(failures)} failed`);
  return failures === 0 ? 0 : 1;
}

try {
  process.exitCode = await prove(Bun.argv[2] ?? '');
} catch (error) {
  console.error(`error: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
