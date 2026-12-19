import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

const infra = new URL('../infra/', import.meta.url).pathname;
const role = `${infra}ansible/roles/argocd/`;

/** Calls one function of the role's module with `args`, by the Python that runs it on a node. */
function callModule(name: string, ...args: readonly unknown[]): unknown {
  const python = Bun.which('python3');
  if (python === null)
    throw new Error('this test runs the module with python3, and none is on PATH');
  const child = Bun.spawnSync([
    ...[python, '-I', '-B', '-c'],
    [
      'import importlib.util, json, sys',
      'spec = importlib.util.spec_from_file_location("puni_argocd", sys.argv[1])',
      'module = importlib.util.module_from_spec(spec)',
      'spec.loader.exec_module(module)',
      'print(json.dumps(getattr(module, sys.argv[2])(*json.loads(sys.argv[3]))))',
    ].join('\n'),
    `${role}library/puni_argocd.py`,
    name,
    JSON.stringify(args),
  ]);
  if (child.exitCode !== 0) {
    throw new Error(`${name} failed: ${child.stderr.toString().trim().split('\n').at(-1) ?? ''}`);
  }
  return JSON.parse(child.stdout.toString()) as unknown;
}

const readJson = (path: string) => JSON.parse(readFileSync(path, 'utf8')) as unknown;

interface Container {
  name: string;
  image: string;
  resources?: { limits?: { cpu?: string; memory?: string } };
}

interface Rendered {
  kind: string;
  metadata: { name: string; namespace?: string; labels?: Record<string, string> };
  spec?: {
    type?: string;
    template?: {
      spec: {
        nodeSelector?: Record<string, string>;
        tolerations?: unknown[];
        initContainers?: Container[];
        containers: Container[];
      };
    };
  };
}

/** A workload of the makers' install, as their manifest writes it: by tag, on any Linux server. */
const workload = (
  kind: string,
  name: string,
  containers: readonly Container[],
  init: readonly Container[] = [],
) => ({
  apiVersion: 'apps/v1',
  kind,
  metadata: { name },
  spec: {
    template: {
      spec: {
        nodeSelector: { 'kubernetes.io/os': 'linux' },
        ...(init.length === 0 ? {} : { initContainers: init }),
        containers,
      },
    },
  },
});

const argocd = 'quay.io/argoproj/argocd:v3.6.6';
const redis = 'public.ecr.aws/docker/library/redis:8.10.1-alpine';
const makers = [
  {
    apiVersion: 'apiextensions.k8s.io/v1',
    kind: 'CustomResourceDefinition',
    metadata: { name: 'applications.argoproj.io' },
  },
  // A ConfigMap's values, as the makers write them, under a key the lint keeps out of names.
  JSON.parse(
    '{"apiVersion": "v1", "kind": "ConfigMap", "metadata": {"name": "argocd-cm"}, "data": {"timeout.reconciliation": "180s"}}',
  ) as unknown,
  { apiVersion: 'v1', kind: 'ConfigMap', metadata: { name: 'argocd-rbac-cm' } },
  {
    apiVersion: 'v1',
    kind: 'Service',
    metadata: { name: 'argocd-server' },
    spec: { ports: [{ port: 443 }] },
  },
  {
    apiVersion: 'v1',
    kind: 'Service',
    metadata: { name: 'argocd-dex-server' },
    spec: { ports: [{ port: 5556 }] },
  },
  workload('StatefulSet', 'argocd-application-controller', [
    { name: 'argocd-application-controller', image: argocd },
  ]),
  workload('Deployment', 'argocd-server', [{ name: 'argocd-server', image: argocd }]),
  workload(
    'Deployment',
    'argocd-repo-server',
    [{ name: 'argocd-repo-server', image: argocd }],
    [{ name: 'copyutil', image: argocd }],
  ),
  workload(
    'Deployment',
    'argocd-redis',
    [{ name: 'redis', image: redis }],
    [{ name: 'secret-init', image: argocd }],
  ),
  workload(
    'Deployment',
    'argocd-dex-server',
    [{ name: 'dex', image: 'ghcr.io/dexidp/dex:v2.46.0' }],
    [{ name: 'copyutil', image: argocd }],
  ),
];

/** The values a rendered ConfigMap holds. */
const valuesOf = (object: Rendered | undefined): unknown =>
  object === undefined ? undefined : Reflect.get(object, 'data');

const podsOf = (rendered: readonly Rendered[]) =>
  rendered.flatMap((object) =>
    object.spec?.template === undefined ? [] : [{ object, pod: object.spec.template.spec }],
  );

/** A Kubernetes quantity of processors or memory, in cores or GiB. */
function quantity(value: string | undefined): number {
  const [, count = 'NaN', unit = ''] = /^(\d+(?:\.\d+)?)(m|Mi|Gi)?$/u.exec(value ?? '') ?? [];
  const factor: Record<string, number> = { '': 1, m: 1 / 1000, Mi: 1 / 1024, Gi: 1 };
  return Number(count) * (factor[unit] ?? Number.NaN);
}

test('[p20] Argo CD is locked by checksum and digest, and each of its pods selects the label delivery', () => {
  // The lock: the makers' full install of one version, by address and checksum, and each image
  // it names with the reference by digest it runs instead.
  const versions = readJson(`${infra}ansible/versions.json`) as {
    argocd: { version: string; url: string; checksum: string; images: Record<string, string> };
  };
  const lock = versions.argocd;
  expect(lock.version).toBe('v3.6.6');
  expect(lock.url).toBe(
    `https://raw.githubusercontent.com/argoproj/argo-cd/${lock.version}/manifests/install.yaml`,
  );
  expect(lock.checksum).toMatch(/^sha256:[0-9a-f]{64}$/u);
  for (const [named, locked] of Object.entries(lock.images)) {
    expect(locked).toMatch(/^[a-z0-9./-]+:[\w.-]+@sha256:[0-9a-f]{64}$/u);
    expect(locked.split('@')[0]?.split(':').at(-1)).toBe(named.split(':').at(-1));
  }
  const defaults = parse(readFileSync(`${role}defaults/main.yml`, 'utf8')) as Record<
    string,
    unknown
  >;
  expect(String(defaults['argocd_package'])).toContain(').argocd }}');

  // What the role changes of the manifest, by its constants and the placement file.
  const constants = parse(readFileSync(`${role}vars/main.yml`, 'utf8')) as {
    argocd_namespace: string;
    argocd_label: string;
    argocd_joined_taint: string;
    argocd_dropped: string;
    argocd_resources: Record<string, { limits: { cpu: string; memory: string } }>;
    argocd_settings: Record<string, Record<string, string>>;
  };
  const placementFile = readJson(`${infra}cluster/placement.json`) as {
    nodeLabel: { prefix: string; value: string };
    joinedTaint: string;
    namespaceLabel: string;
    shares: Record<string, { memoryGiB: number; processors: number }>;
  };
  expect(constants.argocd_joined_taint).toBe(placementFile.joinedTaint);
  const placement = {
    prefix: placementFile.nodeLabel.prefix,
    value: placementFile.nodeLabel.value,
    namespaceLabel: placementFile.namespaceLabel,
    label: constants.argocd_label,
    joinedTaint: constants.argocd_joined_taint,
  };
  const label = `${placement.prefix}${constants.argocd_label}`;
  const rendered = callModule(
    'render',
    makers,
    constants.argocd_namespace,
    lock.images,
    constants.argocd_resources,
    placement,
    constants.argocd_settings,
    constants.argocd_dropped,
  ) as Rendered[];
  const refused = (objects: readonly Rendered[]) =>
    callModule(
      'refusals',
      objects,
      Object.values(lock.images),
      placement,
      constants.argocd_dropped,
    ) as string[];
  expect(refused(rendered)).toEqual([]);

  // Its namespace first, which is the label's; without Dex; every object in it but the cluster's.
  expect(rendered[0]).toMatchObject({
    kind: 'Namespace',
    metadata: { name: 'argocd', labels: { [placement.namespaceLabel]: 'delivery' } },
  });
  expect(
    rendered.map((object) => object.metadata.name).filter((name) => name.includes('dex')),
  ).toEqual([]);
  expect(
    rendered
      .filter((object) => !['Namespace', 'CustomResourceDefinition'].includes(object.kind))
      .every((object) => object.metadata.namespace === 'argocd'),
  ).toBe(true);
  expect(rendered.find((object) => object.kind === 'Service')?.spec?.type).toBe('ClusterIP');
  // Admin off, the viewer reads alone, and the makers' own settings are kept.
  expect(valuesOf(rendered.find((object) => object.metadata.name === 'argocd-cm'))).toMatchObject({
    'admin.enabled': 'false',
    'accounts.viewer': 'login',
    'timeout.reconciliation': '180s',
  });
  expect(valuesOf(rendered.find((object) => object.metadata.name === 'argocd-rbac-cm'))).toEqual({
    'policy.default': '',
    'policy.csv': 'g, viewer, role:readonly\n',
  });

  // Every pod selects the label delivery and tolerates a joined server; every image is locked.
  const pods = podsOf(rendered);
  expect(pods.map(({ object }) => object.metadata.name)).toEqual([
    'argocd-application-controller',
    'argocd-server',
    'argocd-repo-server',
    'argocd-redis',
  ]);
  for (const { pod } of pods) {
    expect(pod.nodeSelector).toEqual({ 'kubernetes.io/os': 'linux', [label]: placement.value });
    expect(pod.tolerations).toEqual([{ key: placement.joinedTaint, operator: 'Exists' }]);
    for (const container of [...(pod.initContainers ?? []), ...pod.containers]) {
      expect(Object.values(lock.images)).toContain(container.image);
      expect(container.resources).toEqual(constants.argocd_resources[container.name]);
    }
  }

  // Seen failing: an image by tag, one the lock does not name, and a pod without the label.
  const changed = (change: (copy: Rendered[]) => void) => {
    const copy = structuredClone(rendered);
    change(copy);
    return refused(copy);
  };
  const server = (copy: Rendered[]) =>
    copy.find((object) => object.kind === 'Deployment' && object.metadata.name === 'argocd-server')
      ?.spec?.template?.spec;
  expect(
    changed((copy) => {
      const pod = server(copy);
      if (pod?.containers[0] !== undefined) pod.containers[0].image = argocd;
    }),
  ).toEqual([`Deployment/argocd-server runs ${argocd}, which is not a locked image by digest`]);
  const unlocked = callModule(
    'render',
    [
      workload('Deployment', 'extra', [
        { name: 'argocd-server', image: 'docker.io/library/nginx:1' },
      ]),
    ],
    constants.argocd_namespace,
    lock.images,
    constants.argocd_resources,
    placement,
    constants.argocd_settings,
    constants.argocd_dropped,
  ) as Rendered[];
  expect(refused(unlocked)).toEqual([
    'Deployment/extra runs docker.io/library/nginx:1, which is not a locked image by digest',
  ]);
  expect(
    changed((copy) => {
      const pod = server(copy);
      if (pod !== undefined) delete pod.nodeSelector;
    }),
  ).toEqual([`Deployment/argocd-server does not select ${label}=${placement.value}`]);

  // The limits of all its containers add up to no more than the label's share.
  const share = placementFile.shares[constants.argocd_label];
  const limits = Object.values(constants.argocd_resources).map((one) => one.limits);
  expect(limits.reduce((sum, one) => sum + quantity(one.cpu), 0)).toBeLessThanOrEqual(
    share?.processors ?? 0,
  );
  expect(limits.reduce((sum, one) => sum + quantity(one.memory), 0)).toBeLessThanOrEqual(
    share?.memoryGiB ?? 0,
  );
});

interface CommandCase {
  id: string;
  probe: { kind: string; argv?: string[] };
  expect: { stdout?: string[]; excludes?: string[] };
}

test('[p20] while no server holds the label delivery, each case of Argo CD finds it not applied', () => {
  const constants = parse(readFileSync(`${role}vars/main.yml`, 'utf8')) as Record<string, string>;
  const note = constants['argocd_unheld_note']?.replace('{{ argocd_label }}', 'delivery') ?? '';
  expect(note).toBe('Argo CD is not applied, as no server holds the placement label delivery');
  // Nothing in the note is special to a pattern, so regex_escape leaves it as it is.
  expect(note).toMatch(/^[\w ,]+$/u);
  expect(constants['argocd_unheld_arg']).toBe(
    "{{ '' if argocd_label_held | bool else argocd_unheld_note }}",
  );
  expect(constants['argocd_unheld']).toBe(
    "{{ '' if argocd_label_held | bool else '^' ~ (argocd_unheld_note | regex_escape) ~ '$|' }}",
  );
  const tasks = readFileSync(`${role}tasks/main.yml`, 'utf8');
  expect(tasks).toContain("msg: '{{ argocd_unheld_note }}'");

  const file = parse(readFileSync(`${infra}ansible/tests/plat/cases.yml`, 'utf8')) as {
    cases: CommandCase[];
  };
  const argocdCases = file.cases.filter((one) => one.id.startsWith('plat.argocd.'));
  // Only unexposed holds without Argo CD: no Service or route of it is there either.
  const unheld = argocdCases.filter((one) => one.id !== 'plat.argocd.unexposed');
  expect(unheld.map((one) => one.id)).toEqual([
    'plat.argocd.locked',
    'plat.argocd.healthy',
    'plat.argocd.viewer',
    'plat.argocd.default-project',
    'plat.argocd.impersonation',
  ]);
  const unheldPattern = `^${note}$|`;
  const bash = Bun.which('bash');
  if (bash === null) throw new Error('this test runs each probe with bash, and none is on PATH');
  for (const one of unheld) {
    const argv = one.probe.argv ?? [];
    expect(one.probe.kind).toBe('command');
    expect(argv.slice(0, 2)).toEqual(['bash', '-c']);
    expect(argv[4]).toBe('{{ argocd_unheld_arg }}');
    // The probe given the note, as Ansible fills it where no server holds the label: it reads
    // nothing of the cluster (no k3s is called), prints the note and exits 0.
    const filled = argv.slice(2).map((arg, index) => (index === 2 ? note : arg));
    const child = Bun.spawnSync([bash, '-c', ...filled], { env: { PATH: '/nonexistent' } });
    const output = child.stdout.toString();
    expect({ id: one.id, output, exit: child.exitCode }).toEqual({
      id: one.id,
      output: `${note}\n`,
      exit: 0,
    });
    // Each stdout pattern accepts it by argocd_unheld alone; each excluded one stays unmatched.
    const stdout = one.expect.stdout ?? [];
    expect(stdout.length).toBeGreaterThan(0);
    for (const pattern of stdout) {
      expect(pattern.startsWith('{{ argocd_unheld }}^')).toBe(true);
      const resolved = pattern
        .replace('{{ argocd_unheld }}', unheldPattern)
        .replaceAll(/\{\{.*?\}\}/gu, 'X');
      expect(new RegExp(resolved, 'm').test(output)).toBe(true);
      // Where a server holds it, argocd_unheld is empty and the note matches nothing.
      expect(new RegExp(resolved.slice(unheldPattern.length), 'm').test(output)).toBe(false);
    }
    for (const pattern of one.expect.excludes ?? []) {
      expect(new RegExp(pattern, 'm').test(output)).toBe(false);
    }
  }
});

interface PlatformObject {
  kind: string;
  metadata: { name: string; namespace?: string };
  spec?: Record<string, unknown>;
  roleRef?: { name: string };
  subjects?: unknown[];
}

/** The role's platform objects, as the module makes them for a repository of the test's own. */
const platformObjects = (account = 'platform') =>
  callModule('platform_objects', 'argocd', {
    repository: 'https://example.test/puni-01.git',
    revision: 'main',
    destination: 'https://kubernetes.default.svc',
    releases: 'infra/cluster/releases/platform',
    units: 'infra/cluster/platform',
    account,
  }) as PlatformObject[];

test('[p20] the project default reads no repository and delivers nowhere', () => {
  const objects = platformObjects();
  const projects = objects.filter((object) => object.kind === 'AppProject');
  expect(projects.map((project) => project.metadata.name)).toEqual(['default', 'platform']);
  expect(projects[0]?.spec).toMatchObject({
    sourceRepos: [],
    destinations: [],
    clusterResourceWhitelist: [],
  });
  expect(projects[1]?.spec?.['sourceRepos']).toEqual(['https://example.test/puni-01.git']);
});

test('[p20] Argo CD makes a platform unit as the account the project platform names, and nothing as itself', () => {
  const constants = parse(readFileSync(`${role}vars/main.yml`, 'utf8')) as {
    argocd_settings: Record<string, Record<string, string>>;
    argocd_platform_account: string;
  };
  expect(constants.argocd_settings['argocd-cm']?.['application.sync.impersonation.enabled']).toBe(
    'true',
  );
  const account = constants.argocd_platform_account;
  const objects = platformObjects(account);
  const platform = objects.find(
    (one) => one.kind === 'AppProject' && one.metadata.name === 'platform',
  );
  expect(platform?.spec?.['destinationServiceAccounts']).toEqual([
    {
      server: 'https://kubernetes.default.svc',
      namespace: '*',
      defaultServiceAccount: `argocd:${account}`,
    },
  ]);
  expect(objects.find((one) => one.kind === 'ServiceAccount')?.metadata).toEqual({
    name: account,
    namespace: 'argocd',
  });
  const binding = objects.find((one) => one.kind === 'ClusterRoleBinding');
  expect(binding?.roleRef?.name).toBe('cluster-admin');
  expect(binding?.subjects).toEqual([
    { kind: 'ServiceAccount', name: account, namespace: 'argocd' },
  ]);
});
