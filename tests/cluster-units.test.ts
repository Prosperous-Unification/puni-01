import { expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { isIP } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { describeCause } from '@puni-monorepo/shared-failures';
import { removeScratchDirectoriesAfterEach } from '@puni-monorepo/shared-testing';
import { parseAllDocuments } from 'yaml';

const scratch = removeScratchDirectoriesAfterEach();
const cluster = new URL('../infra/cluster/', import.meta.url).pathname;
const fixtures = join(cluster, 'fixtures');

/** Above Bun's default for a test: a first run fetches kustomize. */
const renderTimeout = 60_000;

type Fields = Readonly<Record<string, unknown>>;

const isFields = (value: unknown): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function fieldOf(value: unknown, ...keys: readonly string[]): unknown {
  return keys.reduce<unknown>((at, key) => (isFields(at) ? at[key] : undefined), value);
}

const listOf = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

/** Every object inside `value`, itself included. */
function objectsIn(value: unknown): Fields[] {
  if (Array.isArray(value)) return value.flatMap(objectsIn);
  return isFields(value) ? [value, ...Object.values(value).flatMap(objectsIn)] : [];
}

function stringsIn(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(stringsIn);
  return isFields(value) ? Object.values(value).flatMap(stringsIn) : [];
}

function readJson(file: string): unknown {
  return JSON.parse(readFileSync(join(cluster, file), 'utf8'));
}

const readPlacement = () => readJson('placement.json') as Placement;

interface ToolLock {
  readonly version: string;
  readonly url: string;
  readonly checksum: string;
}

const environments = ['dev0', 'stag', 'prod'] as const;
type Environment = (typeof environments)[number];

interface Placement {
  readonly nodeLabel: { readonly prefix: string; readonly value: string };
  readonly joinedTaint: string;
  /** On a namespace: the role, one of `shares`, that its pods and its quota are of. */
  readonly namespaceLabel: string;
  readonly shares: Readonly<
    Record<string, { readonly memoryGiB: number; readonly processors: number }>
  >;
}

interface Registries {
  readonly apps: readonly string[];
  readonly platform: readonly string[];
}

/**
 * The kustomize of `lock` under `cache`, fetched when it is not there. Its directory is named by
 * the checksum and made whole by one rename, so what is there was checked.
 */
async function fetchKustomize(lock: ToolLock, cache: string): Promise<string> {
  const checked = join(cache, `kustomize-${lock.version}-${lock.checksum.slice(-12)}`);
  const binary = join(checked, 'kustomize');
  if (existsSync(binary)) return binary;
  const refuse = (why: string) =>
    new Error(`kustomize ${lock.version} cannot be fetched from ${lock.url}: ${why}`);
  let archive: Uint8Array;
  try {
    const response = await fetch(lock.url);
    if (!response.ok) throw refuse(`it answered ${String(response.status)}`);
    archive = await response.bytes();
  } catch (cause) {
    throw refuse(describeCause(cause));
  }
  const checksum = `sha256:${new Bun.CryptoHasher('sha256').update(archive).digest('hex')}`;
  if (checksum !== lock.checksum) throw refuse(`its checksum is ${checksum}, not ${lock.checksum}`);
  mkdirSync(cache, { recursive: true });
  const unpacked = mkdtempSync(join(cache, 'kustomize-unpacked-'));
  const tar = Bun.spawnSync(['tar', '-xz', '-C', unpacked, 'kustomize'], { stdin: archive });
  if (tar.exitCode !== 0) {
    rmSync(unpacked, { recursive: true });
    throw refuse(`tar failed: ${tar.stderr.toString()}`);
  }
  try {
    renameSync(unpacked, checked);
  } catch (cause) {
    // Another test file may have put the same directory there first.
    if (!existsSync(binary)) throw cause;
    rmSync(unpacked, { recursive: true });
  }
  return binary;
}

let fetched: Promise<string> | undefined;

function lockedKustomize(): Promise<string> {
  const cache = join(Bun.env['XDG_CACHE_HOME'] || join(homedir(), '.cache'), 'puni/tools');
  fetched ??= fetchKustomize(
    (readJson('versions.json') as { kustomize: ToolLock }).kustomize,
    cache,
  );
  return fetched;
}

type Rendered = { readonly objects: readonly Fields[] } | { readonly refused: string };

/** With no way to the network, so a unit that takes a file from elsewhere does not render. */
async function render(directory: string): Promise<Rendered> {
  const closed = 'http://127.0.0.1:9';
  const child = Bun.spawn([await lockedKustomize(), 'build', directory], {
    env: { PATH: '/nonexistent', HTTP_PROXY: closed, HTTPS_PROXY: closed },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [text, errors, exitCode] = await Promise.all([
    child.stdout.text(),
    child.stderr.text(),
    child.exited,
  ]);
  if (exitCode !== 0) return { refused: errors.trim() };
  const objects = parseAllDocuments(text).map((document) => document.toJS() as unknown);
  return { objects: objects.filter(isFields) };
}

type Unit =
  | { readonly kind: 'app'; readonly app: string; readonly environment: Environment }
  | { readonly kind: 'platform' };

const nameOf = (object: Fields) =>
  `${textOf(object['kind'])} ${textOf(fieldOf(object, 'metadata', 'name'))}`;

/** What an app may be made of. Any other kind is refused, so none goes unjudged. */
const appKinds = new Set([
  'ConfigMap',
  'CronJob',
  'Deployment',
  'Ingress',
  'Job',
  'Service',
  'ServiceAccount',
]);

/** The kinds that have no namespace, among those a unit of the platform declares. */
const clusterKinds = new Set([
  'ClusterRole',
  'ClusterRoleBinding',
  'CustomResourceDefinition',
  'Namespace',
  'PriorityClass',
  'StorageClass',
  'ValidatingAdmissionPolicy',
  'ValidatingAdmissionPolicyBinding',
]);

const routeKind = /^Ingress$|Route(?:TCP|UDP)?$|^Gateway$/u;

function kindProblems(object: Fields, unit: Unit): string[] {
  const kind = textOf(object['kind']);
  if (kind === 'Secret') {
    return ['stands in a public repository: a secret comes from the owner-held vars file'];
  }
  if (unit.kind === 'platform') {
    return routeKind.test(kind)
      ? ['opens a route: no unit of the platform answers outside the cluster']
      : [];
  }
  if (kind === 'PersistentVolumeClaim') return [claimProblem];
  return appKinds.has(kind) ? [] : [`is of a kind no app may hold: ${[...appKinds].join(', ')}`];
}

const claimProblem =
  'claims a volume: the environments unit declares the claims of apps, so no release deletes data';

function claimProblems(object: Fields, unit: Unit): string[] {
  const claims = objectsIn(object).some(
    (part) => 'volumeClaimTemplate' in part || 'volumeClaimTemplates' in part,
  );
  return unit.kind === 'app' && claims ? [claimProblem] : [];
}

/** The images an object names: of its containers, and of volumes made of an image. */
function imagesOf(object: Fields): string[] {
  return objectsIn(object)
    .map(({ image }) => textOf(isFields(image) ? image['reference'] : image))
    .filter((image) => image !== '');
}

/** The repository with its registry written out, as a container runtime reads a short name. */
function repositoryOf(image: string): string {
  const repository = image.replace(/@.*$/u, '').replace(/:[^:/]*$/u, '');
  const [first = '', ...rest] = repository.split('/');
  if (rest.length === 0) return `docker.io/library/${repository}`;
  return /[.:]|^localhost$/u.test(first) ? repository : `docker.io/${repository}`;
}

function imageProblems(object: Fields, unit: Unit): string[] {
  const listed = (readJson('registries.json') as Registries)[
    unit.kind === 'app' ? 'apps' : 'platform'
  ];
  return imagesOf(object).flatMap((image) => {
    // Its release file gives the digest, and the repository comes with it.
    if (unit.kind === 'app' && image === unit.app) return [];
    const repository = repositoryOf(image);
    return [
      ...(/@sha256:[0-9a-f]{64}$/u.test(image) ? [] : [`runs ${image}, which names no digest`]),
      ...(listed.some((registry) => repository.startsWith(`${registry}/`))
        ? []
        : [`runs ${image}, from a registry that registries.json does not list for it`]),
    ];
  });
}

function limitProblems(object: Fields): string[] {
  return objectsIn(object)
    .filter(({ image }) => typeof image === 'string')
    .flatMap((container) =>
      ['cpu', 'memory']
        .filter((resource) => fieldOf(container, 'resources', 'limits', resource) === undefined)
        .map((resource) => `sets no ${resource} limit on ${textOf(container['name'])}`),
    );
}

function serviceProblems(object: Fields): string[] {
  const type = textOf(fieldOf(object, 'spec', 'type') ?? 'ClusterIP');
  return object['kind'] === 'Service' && type !== 'ClusterIP'
    ? [`is a ${type}: Traefik alone takes requests from outside, so it must be a ClusterIP`]
    : [];
}

/** A network (`0.0.0.0/0`, as a network policy names one) is no server's address, nor is loopback. */
function holdsServerAddress(text: string): boolean {
  const open = /^(?:127\..*|0\.0\.0\.0|::1?)$/u;
  return [
    ...text.matchAll(/(?<![\w.:])([\d.]{7,15}|[\da-f]*:[\da-f.:]*:[\da-f.]*)(\/\d+)?/giu),
  ].some(
    ([, address = '', network]) =>
      network === undefined && isIP(address) !== 0 && !open.test(address.toLowerCase()),
  );
}

function addressProblems(object: Fields): string[] {
  return stringsIn(object).some(holdsServerAddress) ? ["holds a server's address"] : [];
}

/** What a container or a ConfigMap sets, by name. */
function settingsOf(object: Fields): (readonly [string, string])[] {
  const variables = objectsIn(object).flatMap(({ env }) =>
    listOf(env).map((entry) => [fieldOf(entry, 'name'), fieldOf(entry, 'value')] as const),
  );
  const held = object['kind'] === 'ConfigMap' ? fieldOf(object, 'data') : undefined;
  return [...variables, ...Object.entries(isFields(held) ? held : {})].map(
    ([name, value]) => [textOf(name), textOf(value)] as const,
  );
}

const withoutPort = (host: string) => host.replace(/:\d+$/u, '').replace(/^\[(.*)\]$/u, '$1');

function hostsOf(object: Fields): string[] {
  const named = objectsIn(object).flatMap(({ host, hosts }) =>
    [host, ...listOf(hosts)].map(textOf).filter((name) => name !== ''),
  );
  const inAddresses = stringsIn(object).flatMap((text) =>
    [...text.matchAll(/\b[a-z][\w+.-]*:\/\/([^\s/?#"'`,]+)/giu)].map(([, authority = '']) =>
      authority.replace(/^.*@/u, ''),
    ),
  );
  const settings = settingsOf(object)
    .map(([, value]) => value)
    .filter((value) => /^(?:[a-z\d-]+\.)+[a-z]{2,}(?::\d+)?$/iu.test(value));
  return [...new Set([...named, ...inAddresses, ...settings].map(withoutPort))];
}

function hostProblems(object: Fields, unit: Unit): string[] {
  if (unit.kind === 'platform') return [];
  const own = `${unit.app}.${unit.environment}.internal`;
  const rules = listOf(fieldOf(object, 'spec', 'rules'));
  const open =
    object['kind'] === 'Ingress' &&
    (fieldOf(object, 'spec', 'defaultBackend') !== undefined ||
      rules.some((rule) => fieldOf(rule, 'host') === undefined));
  return [
    ...(open ? [`answers for every host: its one host is ${own}`] : []),
    ...hostsOf(object)
      // An address is addressProblems' to judge.
      .filter((host) => ![own, 'localhost'].includes(host) && isIP(host) === 0)
      .map((host) => `names the host ${host}: the one it may name is ${own}`),
  ];
}

/** SQLite is one file, so two copies of its app would both write it. */
function copyProblems(object: Fields, holdsSqlite: boolean): string[] {
  if (!holdsSqlite || object['kind'] !== 'Deployment') return [];
  const replicas = Number(fieldOf(object, 'spec', 'replicas') ?? 1);
  return [
    ...(replicas <= 1 ? [] : [`runs ${String(replicas)} replicas on one SQLite file`]),
    ...(fieldOf(object, 'spec', 'strategy', 'type') === 'Recreate'
      ? []
      : [
          'starts its new pod beside the old one on one SQLite file: its strategy must be Recreate',
        ]),
  ];
}

const namesSqlite = ([name, value]: readonly [string, string]) =>
  name === 'PUNI_STORE_FILE' || (name === 'PUNI_STORE_DIALECT' && value === 'sqlite');

function rolesOfNamespaces(
  objects: readonly Fields[],
  { namespaceLabel }: Placement,
): ReadonlyMap<string, string> {
  return new Map(
    objects
      .filter(({ kind }) => kind === 'Namespace')
      .map((namespace) => [
        textOf(fieldOf(namespace, 'metadata', 'name')),
        textOf(fieldOf(namespace, 'metadata', 'labels', namespaceLabel)),
      ]),
  );
}

function roleProblems(object: Fields, { namespaceLabel, shares }: Placement): string[] {
  if (object['kind'] !== 'Namespace') return [];
  const name = textOf(fieldOf(object, 'metadata', 'name'));
  const role = textOf(fieldOf(object, 'metadata', 'labels', namespaceLabel));
  if (!(role in shares)) {
    return [
      `names no role: its label ${namespaceLabel} is one of ${Object.keys(shares).join(', ')}`,
    ];
  }
  const environment = environments.find((known) => name.endsWith(`-${known}`));
  return environment === undefined || environment === role
    ? []
    : [`is an app's ${environment} with the role ${role}`];
}

function namespaceProblems(object: Fields, own: readonly string[]): string[] {
  const namespace = fieldOf(object, 'metadata', 'namespace');
  if (namespace === undefined) {
    return clusterKinds.has(textOf(object['kind'])) ? [] : ['names no namespace'];
  }
  return own.includes(textOf(namespace))
    ? []
    : [`is in the namespace ${textOf(namespace)}, not in its unit's: ${own.join(', ')}`];
}

function placementProblems(
  object: Fields,
  role: string,
  { nodeLabel, joinedTaint }: Placement,
): string[] {
  const pods = objectsIn(object).filter(({ containers }) => Array.isArray(containers));
  return pods.flatMap((pod) => {
    const selected = Object.entries(isFields(pod['nodeSelector']) ? pod['nodeSelector'] : {})
      .filter(([label]) => label.startsWith(nodeLabel.prefix))
      .map(([label, value]) => `${label}=${String(value)}`);
    const own = `${nodeLabel.prefix}${role}=${nodeLabel.value}`;
    const tolerates = listOf(pod['tolerations']).some(
      (toleration) =>
        fieldOf(toleration, 'key') === joinedTaint &&
        fieldOf(toleration, 'operator') === 'Exists' &&
        fieldOf(toleration, 'effect') === undefined,
    );
    return [
      ...(selected.join() === own
        ? []
        : [`selects ${selected.join(' and ') || 'no placement label'} where its role is ${own}`]),
      ...(tolerates
        ? []
        : [
            `does not tolerate ${joinedTaint} with every effect, so it cannot run on a joined server`,
          ]),
    ];
  });
}

function unitProblems(rendered: Rendered, unit: Unit, placement: Placement): string[] {
  if ('refused' in rendered) {
    return [`does not render from this repository's files alone: ${rendered.refused}`];
  }
  const { objects } = rendered;
  const holdsSqlite = objects.flatMap(settingsOf).some(namesSqlite);
  const roles: ReadonlyMap<string, string> =
    unit.kind === 'app'
      ? new Map([[`${unit.app}-${unit.environment}`, unit.environment]])
      : rolesOfNamespaces(objects, placement);
  return objects.flatMap((object) => {
    const kinds = kindProblems(object, unit);
    // The rest of a kind that is refused whole would only repeat it.
    if (kinds.length > 0) return kinds.map((problem) => `${nameOf(object)} ${problem}`);
    const role = roles.get(textOf(fieldOf(object, 'metadata', 'namespace')));
    return [
      ...claimProblems(object, unit),
      ...imageProblems(object, unit),
      ...limitProblems(object),
      ...serviceProblems(object),
      ...addressProblems(object),
      ...hostProblems(object, unit),
      ...copyProblems(object, holdsSqlite),
      ...roleProblems(object, placement),
      ...namespaceProblems(object, [...roles.keys()]),
      ...(role === undefined ? [] : placementProblems(object, role, placement)),
    ].map((problem) => `${nameOf(object)} ${problem}`);
  });
}

const quantityUnits: Readonly<Record<string, number>> = {
  '': 1,
  m: 1e-3,
  k: 1e3,
  M: 1e6,
  G: 1e9,
  T: 1e12,
  Ki: 2 ** 10,
  Mi: 2 ** 20,
  Gi: 2 ** 30,
  Ti: 2 ** 40,
};

/** A Kubernetes quantity such as `500m` or `3Gi`; `undefined` when it is none. */
function quantityOf(value: unknown): number | undefined {
  const [, count, unit = ''] = /^(\d+(?:\.\d+)?)([a-zA-Z]*)$/u.exec(String(value)) ?? [];
  const factor = quantityUnits[unit];
  return count === undefined || factor === undefined ? undefined : Number(count) * factor;
}

/** Over every unit of the platform at once, since a share belongs to its label and not to a unit. */
function quotaProblems(units: readonly (readonly Fields[])[], placement: Placement): string[] {
  const roles = rolesOfNamespaces(units.flat(), placement);
  const quotas = units
    .flat()
    .filter(({ kind }) => kind === 'ResourceQuota')
    .map((quota) => {
      const namespace = textOf(fieldOf(quota, 'metadata', 'namespace'));
      const limit = (name: string) => quantityOf(fieldOf(quota, 'spec', 'hard', name));
      return {
        namespace,
        role: roles.get(namespace),
        memoryGiB: (limit('limits.memory') ?? Number.NaN) / 2 ** 30,
        processors: limit('limits.cpu') ?? Number.NaN,
      };
    });
  const unbounded = quotas
    .filter(({ memoryGiB, processors }) => Number.isNaN(memoryGiB + processors))
    .map(({ namespace }) => `the quota of ${namespace} must set limits.cpu and limits.memory`);
  const beyond = Object.entries(placement.shares).flatMap(([role, share]) =>
    (['memoryGiB', 'processors'] as const).flatMap((resource) => {
      const total = quotas
        .filter((quota) => quota.role === role)
        .reduce((sum, quota) => sum + quota[resource], 0);
      return total > share[resource]
        ? [
            `the quotas of ${role} add up to ${resource} ${String(total)}, beyond its share of ${String(share[resource])}`,
          ]
        : [];
    }),
  );
  return [...unbounded, ...beyond];
}

/** The directories in `directory`; none while nobody has made it, as platform/ before its first unit. */
function directoriesIn(directory: string): string[] {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map(({ name }) => name)
    .sort();
}

/** What is wrong with everything under `tree`, which is laid out as infra/cluster is. */
async function treeProblems(tree: string): Promise<string[]> {
  const placement = readPlacement();
  const apps = directoriesIn(join(tree, 'apps'));
  const misplaced = apps.flatMap((app) => {
    const found = directoriesIn(join(tree, 'apps', app)).join();
    const expected = ['base', ...environments].sort().join();
    return found === expected ? [] : [`apps/${app} holds ${found}, not ${expected}`];
  });
  const units = [
    ...apps.flatMap((app) =>
      environments.map((environment) => ({
        path: `apps/${app}/${environment}`,
        unit: { kind: 'app', app, environment } as const,
      })),
    ),
    ...directoriesIn(join(tree, 'platform')).map((name) => ({
      path: `platform/${name}`,
      unit: { kind: 'platform' } as const,
    })),
  ];
  const judged = await Promise.all(
    units.map(async ({ path, unit }) => ({
      path,
      unit,
      rendered: await render(join(tree, path)),
    })),
  );
  const platform = judged.flatMap(({ unit, rendered }) =>
    unit.kind === 'platform' && 'objects' in rendered ? [rendered.objects] : [],
  );
  return [
    ...misplaced,
    ...judged.flatMap(({ path, unit, rendered }) =>
      unitProblems(rendered, unit, placement).map((problem) => `${path}: ${problem}`),
    ),
    ...quotaProblems(platform, placement),
  ];
}

/** Each fixture is the stand-in with one fault: an app's in prod, or a unit of the platform. */
async function faultsOf(kind: 'apps' | 'platform', fault: string): Promise<string[]> {
  const placement = readPlacement();
  const rendered = await render(join(fixtures, 'refused', kind, fault));
  const unit: Unit =
    kind === 'apps' ? { kind: 'app', app: 'stand-in', environment: 'prod' } : { kind: 'platform' };
  return [
    ...unitProblems(rendered, unit, placement),
    ...(unit.kind === 'platform' && 'objects' in rendered
      ? quotaProblems([rendered.objects], placement)
      : []),
  ];
}

async function expectFaults(
  kind: 'apps' | 'platform',
  faults: Readonly<Record<string, string>>,
): Promise<void> {
  const given = await Promise.all(
    Object.keys(faults).map(async (fault) => [fault, await faultsOf(kind, fault)] as const),
  );
  for (const [fault, problems] of given) {
    const said = problems.map((problem) => (problem.includes(faults[fault] ?? '') ? '' : problem));
    expect([fault, said]).toEqual([fault, ['']]);
  }
}

const unsafeApps = {
  'image-without-digest':
    'Deployment stand-in runs docker.io/traefik/whoami:v1.11.0, which names no digest',
  'image-of-a-volume': 'runs busybox:1.37.0, which names no digest',
  'image-of-another-registry': 'from a registry that registries.json does not list for it',
  secret: 'Secret stand-in stands in a public repository',
  'load-balancer': 'Service stand-in is a LoadBalancer',
  'node-port': 'Service stand-in is a NodePort',
  'public-host': 'Ingress stand-in names the host stand-in.example.com',
  'public-host-in-a-setting': 'Deployment stand-in names the host stand-in.example.com',
  'public-host-alone-in-a-setting': 'Deployment stand-in names the host stand-in.example.com',
  'public-host-of-a-certificate': 'Ingress stand-in names the host stand-in.example.com',
  'route-without-host': 'Ingress stand-in answers for every host',
  'route-for-the-rest': 'Ingress stand-in answers for every host',
  address: "Deployment stand-in holds a server's address",
  'address-of-ipv6': "Deployment stand-in holds a server's address",
  'another-namespace':
    "ConfigMap settings is in the namespace stand-in-stag, not in its unit's: stand-in-prod",
  'missing-limits': 'Deployment stand-in sets no memory limit on stand-in',
  'volume-claim': 'PersistentVolumeClaim data claims a volume',
  'claim-of-a-pod': 'Deployment stand-in claims a volume',
  'sqlite-with-two-replicas': 'Deployment stand-in runs 2 replicas on one SQLite file',
  'sqlite-with-a-rolling-update': 'its strategy must be Recreate',
  'kind-no-app-needs': 'ClusterRole stand-in is of a kind no app may hold',
  'resource-from-outside': "does not render from this repository's files alone",
} as const;

const misplacedApps = {
  'without-its-label': 'selects no placement label where its role is puni.dev/capability-prod=true',
  'label-of-another-role':
    'selects puni.dev/capability-stag=true where its role is puni.dev/capability-prod=true',
  'without-the-toleration': 'does not tolerate puni.dev/joined',
} as const;

const unsafePlatform = {
  'another-namespace': 'ConfigMap settings is in the namespace canary-prod',
  'without-a-namespace': 'ConfigMap settings names no namespace',
  route: 'Ingress stand-in opens a route',
} as const;

const misplacedPlatform = {
  'label-of-another-role':
    'selects puni.dev/capability-prod=true where its role is puni.dev/capability-ci=true',
  'namespace-without-a-role': 'Namespace unplaced names no role',
  'namespace-of-another-environment': "Namespace canary-prod is an app's prod with the role dev0",
  'quotas-beyond-the-share': 'the quotas of prod add up to memoryGiB 9, beyond its share of 8',
  'processors-beyond-the-share':
    'the quotas of prod add up to processors 4.5, beyond its share of 4',
  'quota-without-a-limit': 'the quota of other-prod must set limits.cpu and limits.memory',
} as const;

test(
  '[p20] an unsafe or unrepeatable unit is refused, each fault with its own message',
  async () => {
    await expectFaults('apps', unsafeApps);
    await expectFaults('platform', unsafePlatform);
  },
  renderTimeout,
);

test(
  '[p20] a workload off its placement label and quotas beyond the share of a label are refused',
  async () => {
    await expectFaults('apps', misplacedApps);
    await expectFaults('platform', misplacedPlatform);
  },
  renderTimeout,
);

test(
  '[p20] every unit renders in each environment and is accepted, as are the stand-ins of the fixtures',
  async () => {
    expect(await treeProblems(cluster)).toEqual([]);
    expect(await treeProblems(fixtures)).toEqual([]);
  },
  renderTimeout,
);

test(
  '[p20] an app with another directory than its base and one per environment is refused',
  async () => {
    const tree = scratch.createDirectory('puni-cluster-');
    for (const name of ['base', 'dev0', 'prod', 'qa', 'stag']) {
      mkdirSync(join(tree, 'apps/new', name), { recursive: true });
    }
    expect(await treeProblems(tree)).toContain(
      'apps/new holds base,dev0,prod,qa,stag, not base,dev0,prod,stag',
    );
  },
  renderTimeout,
);

test('[p20] each fixture of a fault is judged by a test', () => {
  const faults = (kind: string) => directoriesIn(join(fixtures, 'refused', kind));
  expect(faults('apps')).toEqual(Object.keys({ ...unsafeApps, ...misplacedApps }).sort());
  expect(faults('platform')).toEqual(
    Object.keys({ ...unsafePlatform, ...misplacedPlatform }).sort(),
  );
});

test('[p20] a kustomize that cannot be fetched or is another than the locked one is named', async () => {
  const cache = scratch.createDirectory('puni-kustomize-');
  const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response('other') });
  const url = server.url.href;
  const lock = { version: 'v5.8.3', url, checksum: `sha256:${'0'.repeat(64)}` };
  const refusal = async () => {
    const [outcome] = await Promise.allSettled([fetchKustomize(lock, cache)]);
    return outcome.status === 'rejected' ? describeCause(outcome.reason) : 'fetched';
  };
  try {
    expect(await refusal()).toContain(
      `kustomize v5.8.3 cannot be fetched from ${url}: its checksum`,
    );
  } finally {
    await server.stop(true);
  }
  expect(await refusal()).toContain(`kustomize v5.8.3 cannot be fetched from ${url}:`);
  expect(readdirSync(cache)).toEqual([]);
});
