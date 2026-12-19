import { expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { isIP } from 'node:net';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { describeCause } from '@puni-monorepo/shared-failures';
import { removeScratchDirectoriesAfterEach } from '@puni-monorepo/shared-testing';
import { parseAllDocuments, parseDocument } from 'yaml';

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

/** The object at `keys` of `value`, or an empty one where none is there. */
function fieldsOf(value: unknown, ...keys: readonly string[]): Fields {
  const found = fieldOf(value, ...keys);
  return isFields(found) ? found : {};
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
  | { readonly kind: 'platform'; readonly name: string };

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

/**
 * A Secret that asks the cluster for a service account's token and holds nothing itself, as Argo's
 * executor finds its token by one: no value of it stands in the repository.
 */
const isTokenRequest = (object: Fields) =>
  object['type'] === 'kubernetes.io/service-account-token' &&
  object['data'] === undefined &&
  object['stringData'] === undefined;

function kindProblems(object: Fields, unit: Unit): string[] {
  const kind = textOf(object['kind']);
  if (kind === 'Secret') {
    return unit.kind === 'platform' && isTokenRequest(object)
      ? []
      : ['stands in a public repository: a secret comes from the owner-held vars file'];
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

/** What a ConfigMap holds as YAML, such as the container Argo's controller adds to each pod. */
function settingsAsYaml(object: Fields): unknown[] {
  const held = object['kind'] === 'ConfigMap' ? fieldOf(object, 'data') : undefined;
  return Object.values(isFields(held) ? held : {}).flatMap((value) => {
    const document = parseDocument(textOf(value));
    return document.errors.length === 0 ? [document.toJS() as unknown] : [];
  });
}

/**
 * The images an object names: of its containers, of volumes made of an image, and of a container
 * a ConfigMap holds as YAML.
 */
function imagesOf(object: Fields): string[] {
  return [object, ...settingsAsYaml(object)]
    .flatMap(objectsIn)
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

/** The units of CI: their namespaces run the code of the repository's commits, or its engine. */
const fencedUnits = new Set(['argo-workflows', 'ci']);

/** The unit, and its namespace, whose pods run the code of the repository's commits. */
const ciUnit = 'ci';

/**
 * The namespace the pod policy exempts, where a unit of the platform places what is made on the
 * host's files, with the role of the unit's own namespaces: CI's alone, for the provisioner of
 * CI's disk, which makes each claim a directory there.
 */
const hostNamespace = 'kube-system';
const unitsOnTheHost = new Set([ciUnit]);

/** The kinds of volume a CI pod holds beside its claims and sized emptyDirs: the kubelet fills them. */
const filledVolumeKinds = ['secret', 'configMap', 'projected', 'downwardAPI'];

/** What a CI pod may write outside a claim: in an emptyDir, and in a container's own files. */
const smallFilesLimit = '1Gi';

/**
 * What an object in CI's namespace writes elsewhere than on CI's disk, whose storage classes are
 * `classes`: a claim of another class or of none, which the server's default class takes, a
 * volume of another kind, an emptyDir without a size or beyond the limit, and a container that
 * does not limit what it writes outside a volume. A pod, a workflow or a template of one alike.
 */
function diskProblems(object: Fields, classes: readonly string[]): string[] {
  const own = `CI's claims are of ${classes.join(', ') || 'a class CI does not have'}`;
  const parts = objectsIn(object);
  const claims = [
    ...(object['kind'] === 'PersistentVolumeClaim' ? [object] : []),
    ...parts
      .flatMap((part) => [part['volumeClaimTemplate'], ...listOf(part['volumeClaimTemplates'])])
      .filter(isFields),
  ];
  const ofClaims = claims.flatMap((claim) => {
    const named = fieldOf(claim, 'spec', 'storageClassName');
    if (typeof named === 'string' && classes.includes(named)) return [];
    const of =
      typeof named === 'string' ? `the storage class ${named}` : "the server's default class";
    return [`claims a volume of ${of}: ${own}`];
  });
  const limit = quantityOf(smallFilesLimit) ?? 0;
  const ofVolumes = parts
    .flatMap((part) => listOf(part['volumes']))
    .flatMap((volume) => {
      const name = textOf(fieldOf(volume, 'name'));
      if (!isFields(volume)) return [];
      if ('emptyDir' in volume) {
        const size = quantityOf(fieldOf(volume, 'emptyDir', 'sizeLimit'));
        if (size === undefined) return [`has the volume ${name} without a size`];
        return size > limit ? [`has the volume ${name} of more than ${smallFilesLimit}`] : [];
      }
      const kinds = ['persistentVolumeClaim', 'ephemeral', ...filledVolumeKinds];
      return kinds.some((kind) => kind in volume)
        ? []
        : [`has the volume ${name}, which writes elsewhere than on CI's disk`];
    });
  const ofContainers = parts
    .filter(({ image }) => typeof image === 'string')
    .flatMap((container) => {
      const named = textOf(container['name']) || 'its container';
      const own = quantityOf(fieldOf(container, 'resources', 'limits', 'ephemeral-storage'));
      if (own === undefined) return [`sets no limit on what ${named} writes outside a volume`];
      return own > limit
        ? [`lets ${named} write more than ${smallFilesLimit} outside a volume`]
        : [];
    });
  return [...ofClaims, ...ofVolumes, ...ofContainers, ...keptProblems(object)];
}

/**
 * What in CI's namespace would let a pod keep writing where the gate and the cluster look for a
 * wall: a LimitRange that gives a container a limit on its own files, as Kubernetes makes its
 * maximum a default too, so a container that names none passes; and a workflow that keeps its
 * claims when it fails, which hold CI's disk until someone deletes it.
 */
function keptProblems(object: Fields): string[] {
  const limits = object['kind'] === 'LimitRange' ? listOf(fieldOf(object, 'spec', 'limits')) : [];
  const defaults = limits.some((limit) =>
    ['max', 'default', 'defaultRequest'].some(
      (key) => fieldOf(limit, key, 'ephemeral-storage') !== undefined,
    ),
  );
  const keeps = objectsIn(object).some(
    (part) =>
      listOf(part['volumeClaimTemplates']).length > 0 &&
      fieldOf(part, 'volumeClaimGC', 'strategy') !== 'OnWorkflowCompletion',
  );
  return [
    ...(defaults
      ? ['gives a container that names no limit on its own files one, so none is refused']
      : []),
    ...(keeps
      ? ['keeps its claims when it fails: its volumeClaimGC.strategy must be OnWorkflowCompletion']
      : []),
  ];
}

/** The storage classes of CI's own disk, as CI's unit, rendered as `objects`, declares them. */
const storageClassesIn = (objects: readonly Fields[]) =>
  objects
    .filter(({ kind }) => kind === 'StorageClass')
    .map((storageClass) => textOf(fieldOf(storageClass, 'metadata', 'name')));

const selectsEveryPod = (selector: unknown) =>
  isFields(selector) &&
  listOf(selector['matchExpressions']).length === 0 &&
  Object.keys(isFields(selector['matchLabels']) ? selector['matchLabels'] : {}).length === 0;

const objectsInNamespace = (objects: readonly Fields[], namespace: string, kind: string) =>
  objects.filter(
    (object) => object['kind'] === kind && fieldOf(object, 'metadata', 'namespace') === namespace,
  );

/** What a namespace among `objects` lacks of what holds its pods: a quota and a network policy. */
function enclosureProblems(
  objects: readonly Fields[],
  namespace: string,
  quotaKeys: readonly string[],
): string[] {
  const quoted = objectsInNamespace(objects, namespace, 'ResourceQuota').some((quota) =>
    quotaKeys.every((key) => fieldOf(quota, 'spec', 'hard', key) !== undefined),
  );
  const fenced = objectsInNamespace(objects, namespace, 'NetworkPolicy').some(
    (policy) =>
      selectsEveryPod(fieldOf(policy, 'spec', 'podSelector')) &&
      ['Ingress', 'Egress'].every((type) =>
        listOf(fieldOf(policy, 'spec', 'policyTypes')).includes(type),
      ),
  );
  return [
    ...(quoted ? [] : [`has no quota that sets ${quotaKeys.join(', ')}`]),
    ...(fenced
      ? []
      : ['has no network policy that holds each of its pods in, both coming and going']),
  ];
}

/**
 * What each namespace of CI's units lacks of its fence: a quota on processors, memory, files and
 * pods, a network policy that holds every pod in both ways, and no token for a pod by default.
 */
function fenceProblems(objects: readonly Fields[], unit: Unit): string[] {
  if (unit.kind !== 'platform' || !fencedUnits.has(unit.name)) return [];
  const quotaKeys = ['limits.cpu', 'limits.memory', 'limits.ephemeral-storage', 'pods'];
  return objects
    .filter(({ kind }) => kind === 'Namespace')
    .flatMap((namespace) => {
      const name = textOf(fieldOf(namespace, 'metadata', 'name'));
      const tokenless = objectsInNamespace(objects, name, 'ServiceAccount').some(
        (account) =>
          fieldOf(account, 'metadata', 'name') === 'default' &&
          account['automountServiceAccountToken'] === false,
      );
      const ownsDisk = name !== ciUnit || storageClassesIn(objects).length > 0;
      return [
        ...enclosureProblems(objects, name, quotaKeys),
        ...(tokenless
          ? []
          : [
              'gives its pods a token by default: its service account default must set automountServiceAccountToken false',
            ]),
        ...(ownsDisk
          ? []
          : ["has no storage class of CI's disk: its claims would lie on the disk prod writes to"]),
      ].map((problem) => `Namespace ${name} ${problem}`);
    });
}

/** The unit of the platform that makes the namespaces of the apps' environments. */
const environmentsUnit = 'environments';

/** The unit of the platform that tells Argo CD what each environment runs. */
const deliveryUnit = 'delivery';

/**
 * Argo CD's namespace, which the role argocd makes and reads projects and ApplicationSets from
 * alone: the delivery unit's, though the unit does not make it.
 */
function argocdNamespace(): string {
  const file = new URL('../infra/ansible/roles/argocd/vars/main.yml', import.meta.url).pathname;
  const namespace = fieldOf(parseDocument(readFileSync(file, 'utf8')).toJS(), 'argocd_namespace');
  if (typeof namespace !== 'string') throw new Error(`${file} gives no argocd_namespace`);
  return namespace;
}

/**
 * The namespaces of a unit's objects, each with its role: its own, delivery's for Argo CD's, and
 * for a unit on the host's files, the host's namespace with the unit's one role.
 */
function namespacesOfUnit(
  objects: readonly Fields[],
  unit: Unit,
  placement: Placement,
): ReadonlyMap<string, string> {
  if (unit.kind === 'app') return new Map([[`${unit.app}-${unit.environment}`, unit.environment]]);
  const made = rolesOfNamespaces(objects, placement);
  if (unit.name === deliveryUnit) return new Map([...made, [argocdNamespace(), deliveryUnit]]);
  const [role, ...others] = new Set(made.values());
  return unitsOnTheHost.has(unit.name) && role !== undefined && others.length === 0
    ? new Map([...made, [hostNamespace, role]])
    : made;
}

/** What an ApplicationSet must do with what it made, by its name: an environment or the platform. */
interface Keeping {
  /** Its syncPolicy sets preserveResourcesOnDeletion: an Application that goes leaves its app. */
  readonly keepsWhatItDeployed: boolean;
  /** Its syncPolicy may let it delete an Application whose release file is gone. */
  readonly mayDeleteApplications: boolean;
}

/**
 * dev0 alone gives up what it deployed, as `deploy dev0 --off` takes its release file away for
 * Argo CD to delete the app. prod and the platform change only by the owner's approval, so their
 * sets never delete an Application, also when a release file is taken away.
 */
const keepingOfSets: Readonly<Record<string, Keeping>> = {
  prod: { keepsWhatItDeployed: true, mayDeleteApplications: false },
  stag: { keepsWhatItDeployed: true, mayDeleteApplications: true },
  dev0: { keepsWhatItDeployed: false, mayDeleteApplications: true },
  platform: { keepsWhatItDeployed: true, mayDeleteApplications: false },
};

/** The policies of an ApplicationSet under which it never deletes an Application. */
const neverDeleting = new Set(['create-only', 'create-update']);

/** Whether the set leaves a change of its Applications' syncPolicy as it is. */
const ignoresSyncPolicy = (set: Fields) =>
  listOf(fieldOf(set, 'spec', 'ignoreApplicationDifferences')).some(
    (ignored) =>
      listOf(fieldOf(ignored, 'jsonPointers')).includes('/spec/syncPolicy') ||
      listOf(fieldOf(ignored, 'jqPathExpressions')).includes('.spec.syncPolicy'),
  );

/** What is wrong with a destination: a cluster written out by its address instead of named. */
function destinationProblems(destination: unknown): string[] {
  return fieldOf(destination, 'server') === undefined && textOf(fieldOf(destination, 'name')) !== ''
    ? []
    : [
        'writes out the cluster it delivers to: it names it, by the one named value of its unit, so another cluster is a changed line',
      ];
}

/**
 * What an ApplicationSet or project lacks that keeps an app running whatever befalls Argo CD:
 * a set that keeps what it deployed, never deletes an Application where its environment changes
 * only by approval, leaves the hold of `deploy rollback --now` alone, and names its cluster.
 */
function deliveryProblems(object: Fields): string[] {
  if (object['kind'] === 'AppProject') {
    return listOf(fieldOf(object, 'spec', 'destinations')).flatMap(destinationProblems);
  }
  if (object['kind'] !== 'ApplicationSet') return [];
  const name = textOf(fieldOf(object, 'metadata', 'name'));
  const keeping = keepingOfSets[name];
  if (keeping === undefined) {
    return [
      `delivers to no environment the gate knows: a set is named one of ${Object.keys(keepingOfSets).join(', ')}`,
    ];
  }
  const policy = fieldOf(object, 'spec', 'syncPolicy');
  const keeps = fieldOf(policy, 'preserveResourcesOnDeletion') === true;
  const deletes = !neverDeleting.has(textOf(fieldOf(policy, 'applicationsSync')));
  return [
    ...(keeping.keepsWhatItDeployed && !keeps
      ? [
          'does not keep what it deployed: its syncPolicy sets preserveResourcesOnDeletion, so no mistake, move or reinstall of Argo CD stops what runs',
        ]
      : []),
    ...(!keeping.keepsWhatItDeployed && keeps
      ? [
          'keeps what it deployed, which deploy dev0 --off relies on deleting: its syncPolicy leaves preserveResourcesOnDeletion off',
        ]
      : []),
    ...(!keeping.mayDeleteApplications && deletes
      ? [
          'may delete an Application, so a release file taken away stops its app: its syncPolicy sets applicationsSync create-update',
        ]
      : []),
    ...(ignoresSyncPolicy(object)
      ? []
      : [
          'would undo the hold of deploy rollback --now: its ignoreApplicationDifferences names /spec/syncPolicy',
        ]),
    ...destinationProblems(fieldOf(object, 'spec', 'template', 'spec', 'destination')),
  ];
}

/** An environment of an app that `source`, an overlay or a release file, names. */
interface AppEnvironment {
  readonly source: string;
  readonly app: string;
  readonly environment: Environment;
}

/** The environment of each app's overlay, and prod for each release file of prod. */
function appEnvironmentsIn(tree: string): AppEnvironment[] {
  const overlays = directoriesIn(join(tree, 'apps')).flatMap((app) =>
    environments
      .filter((environment) => existsSync(join(tree, 'apps', app, environment)))
      .map((environment) => ({ source: `apps/${app}/${environment}`, app, environment })),
  );
  const prod = join(tree, 'releases/prod');
  const released = existsSync(prod)
    ? readdirSync(prod)
        .filter((file) => file.endsWith('.json'))
        .sort()
        .map((file) => ({
          source: `releases/prod/${file}`,
          app: file.replace(/\.json$/u, ''),
          environment: 'prod' as const,
        }))
    : [];
  return [...overlays, ...released];
}

/**
 * What the environments unit, rendered as `objects`, lacks for each app's environment named: its
 * namespace APP-ENVIRONMENT, a quota on processors, memory and files, and a network policy that
 * holds each of its pods in. Without them an app would run where nothing holds it.
 */
function environmentProblems(
  objects: readonly Fields[],
  named: readonly AppEnvironment[],
): string[] {
  const quotaKeys = ['limits.cpu', 'limits.memory', 'limits.ephemeral-storage'];
  const remedy = `: release platform/${environmentsUnit} with it first`;
  return named.flatMap(({ source, app, environment }) => {
    const namespace = `${app}-${environment}`;
    const namespaceExists = objects.some(
      (object) =>
        object['kind'] === 'Namespace' && fieldOf(object, 'metadata', 'name') === namespace,
    );
    const problems = namespaceExists
      ? enclosureProblems(objects, namespace, quotaKeys)
      : [`has no namespace in platform/${environmentsUnit}`];
    return problems.map((problem) => `${source}: ${namespace} ${problem}${remedy}`);
  });
}

function unitProblems(rendered: Rendered, unit: Unit, placement: Placement): string[] {
  if ('refused' in rendered) {
    return [`does not render from this repository's files alone: ${rendered.refused}`];
  }
  const { objects } = rendered;
  const holdsSqlite = objects.flatMap(settingsOf).some(namesSqlite);
  const roles = namespacesOfUnit(objects, unit, placement);
  const ofCi = unit.kind === 'platform' && unit.name === ciUnit;
  const classes = ofCi ? storageClassesIn(objects) : [];
  const ofObjects = objects.flatMap((object) => {
    const kinds = kindProblems(object, unit);
    // The rest of a kind that is refused whole would only repeat it.
    if (kinds.length > 0) return kinds.map((problem) => `${nameOf(object)} ${problem}`);
    const namespace = textOf(fieldOf(object, 'metadata', 'namespace'));
    const role = roles.get(namespace);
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
      ...deliveryProblems(object),
      ...(role === undefined ? [] : placementProblems(object, role, placement)),
      ...(ofCi && namespace === ciUnit ? diskProblems(object, classes) : []),
    ].map((problem) => `${nameOf(object)} ${problem}`);
  });
  return [...ofObjects, ...fenceProblems(objects, unit)];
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
      unit: { kind: 'platform', name } as const,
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
  const madeByEnvironments = judged.flatMap(({ unit, rendered }) =>
    unit.kind === 'platform' && unit.name === environmentsUnit && 'objects' in rendered
      ? rendered.objects
      : [],
  );
  return [
    ...misplaced,
    ...judged.flatMap(({ path, unit, rendered }) =>
      unitProblems(rendered, unit, placement).map((problem) => `${path}: ${problem}`),
    ),
    ...quotaProblems(platform, placement),
    ...environmentProblems(madeByEnvironments, appEnvironmentsIn(tree)),
  ];
}

/** Each fixture is the stand-in with one fault: an app's in prod, or a unit of the platform. */
async function faultsOf(kind: 'apps' | 'platform', fault: string): Promise<string[]> {
  const placement = readPlacement();
  const rendered = await render(join(fixtures, 'refused', kind, fault));
  const unit: Unit =
    kind === 'apps'
      ? { kind: 'app', app: 'stand-in', environment: 'prod' }
      : { kind: 'platform', name: fault };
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

/** The object a YAML text of a test writes, indented as the test is. */
function objectOf(text: string): Fields {
  const lines = text.split('\n').filter((line) => line.trim() !== '');
  const indent = Math.min(...lines.map((line) => line.length - line.trimStart().length));
  const object: unknown = parseDocument(lines.map((line) => line.slice(indent)).join('\n')).toJS();
  if (!isFields(object)) throw new Error(`the test's YAML is no object: ${text}`);
  return object;
}

test(
  '[p20] the CI namespace without its quota, network policy or token setting is refused',
  async () => {
    const placement = readPlacement();
    const unit = { kind: 'platform', name: 'ci' } as const;
    const rendered = await render(join(cluster, 'platform/ci'));
    const objects = 'objects' in rendered ? rendered.objects : [];
    /** The unit's problems with each object as `change` gives it back, or without it. */
    const changed = (change: (object: Fields) => Fields | undefined) =>
      unitProblems(
        { objects: objects.map(change).filter((object) => object !== undefined) },
        unit,
        placement,
      );
    /** Without every object of a kind, or without the one object named in full. */
    const without = (name: string) => (object: Fields) =>
      [object['kind'], nameOf(object)].includes(name) ? undefined : object;
    const tokenOfDefault = (object: Fields) =>
      nameOf(object) === 'ServiceAccount default'
        ? { ...object, automountServiceAccountToken: true }
        : object;
    const partly = (object: Fields) =>
      object['kind'] === 'NetworkPolicy'
        ? { ...object, spec: { podSelector: { matchLabels: { app: 'one' } } } }
        : object;
    expect(unitProblems(rendered, unit, placement)).toEqual([]);
    expect(changed(without('ResourceQuota'))).toEqual([
      'Namespace ci has no quota that sets limits.cpu, limits.memory, limits.ephemeral-storage, pods',
    ]);
    const unfenced = 'Namespace ci has no network policy that holds each of its pods in';
    expect(changed(without('NetworkPolicy')).join()).toStartWith(unfenced);
    expect(changed(partly).join()).toStartWith(unfenced);
    const token = 'Namespace ci gives its pods a token by default';
    expect(changed(tokenOfDefault).join()).toStartWith(token);
    expect(changed(without('ServiceAccount default')).join()).toStartWith(token);
  },
  renderTimeout,
);

test(
  "[p20] a CI pod that writes elsewhere than on CI's disk is refused",
  async () => {
    const placement = readPlacement();
    const unit = { kind: 'platform', name: ciUnit } as const;
    const rendered = await render(join(cluster, 'platform/ci'));
    const objects = 'objects' in rendered ? rendered.objects : [];
    const [disk = 'none', ...others] = storageClassesIn(objects);
    expect([disk, ...others]).toEqual(['ci-disk']);
    // The cluster refuses what the gate does, by the same class.
    const policies = objects.filter(({ kind }) => kind === 'ValidatingAdmissionPolicy');
    for (const name of ['ci-claims', 'ci-pods']) {
      const policy = policies.find((object) => fieldOf(object, 'metadata', 'name') === name);
      expect([name, JSON.stringify(policy ?? {}).includes(`'${disk}'`)]).toEqual([name, true]);
    }
    const template = objectOf(`
      apiVersion: argoproj.io/v1alpha1
      kind: WorkflowTemplate
      metadata: { name: gate, namespace: ci }
      spec:
        volumeClaimGC: { strategy: OnWorkflowCompletion }
        volumeClaimTemplates:
          - metadata: { name: work }
            spec:
              storageClassName: ${disk}
              accessModes: [ReadWriteOnce]
              resources: { requests: { storage: 1Gi } }
        volumes:
          - { name: scratch, emptyDir: { sizeLimit: 256Mi } }
          - { name: settings, configMap: { name: settings } }
        templates:
          - name: main
            container:
              image: docker.io/library/busybox:1.37.0@sha256:5b0da975d434fb4475a57a353c505122dffbe8b066b7414a3a4391e20bc41028
              resources: { limits: { cpu: 500m, memory: 256Mi, ephemeral-storage: 256Mi } }
    `);
    /** The unit's problems with the template as `change` gives it back. */
    const changed = (change: (spec: Record<string, unknown>) => void) => {
      const spec = structuredClone(fieldOf(template, 'spec')) as Record<string, unknown>;
      change(spec);
      return unitProblems({ objects: [...objects, { ...template, spec }] }, unit, placement);
    };
    const claim = (spec: Record<string, unknown>) =>
      fieldOf(listOf(spec['volumeClaimTemplates'])[0], 'spec') as Record<string, unknown>;
    const volume = (spec: Record<string, unknown>) =>
      listOf(spec['volumes'])[0] as Record<string, unknown>;
    expect(changed(() => undefined)).toEqual([]);
    const own = "CI's claims are of ci-disk";
    expect(
      changed((spec) => Object.assign(claim(spec), { storageClassName: 'local-path' })),
    ).toEqual([`WorkflowTemplate gate claims a volume of the storage class local-path: ${own}`]);
    expect(changed((spec) => Object.assign(claim(spec), { storageClassName: undefined }))).toEqual([
      `WorkflowTemplate gate claims a volume of the server's default class: ${own}`,
    ]);
    expect(changed((spec) => Object.assign(volume(spec), { emptyDir: {} }))).toEqual([
      'WorkflowTemplate gate has the volume scratch without a size',
    ]);
    expect(
      changed((spec) => Object.assign(volume(spec), { emptyDir: { sizeLimit: '2Gi' } })),
    ).toEqual(['WorkflowTemplate gate has the volume scratch of more than 1Gi']);
    expect(
      changed((spec) =>
        Object.assign(spec, { volumes: [{ name: 'host', hostPath: { path: '/' } }] }),
      ),
    ).toEqual([
      "WorkflowTemplate gate has the volume host, which writes elsewhere than on CI's disk",
    ]);
    const ephemeral = {
      name: 'cache',
      ephemeral: { volumeClaimTemplate: { spec: { storageClassName: 'local-path' } } },
    };
    expect(changed((spec) => Object.assign(spec, { volumes: [ephemeral] }))).toEqual([
      `WorkflowTemplate gate claims a volume of the storage class local-path: ${own}`,
    ]);
    const unlimited = (spec: Record<string, unknown>) => {
      const container = fieldOf(listOf(spec['templates'])[0], 'container');
      Object.assign(container as object, { resources: { limits: { cpu: '1', memory: '1Gi' } } });
    };
    expect(changed(unlimited)).toEqual([
      'WorkflowTemplate gate sets no limit on what its container writes outside a volume',
    ]);
    const large = (spec: Record<string, unknown>) => {
      const container = fieldOf(listOf(spec['templates'])[0], 'container');
      const limits = { cpu: '1', memory: '1Gi', 'ephemeral-storage': '2Gi' };
      Object.assign(container as object, { resources: { limits } });
    };
    expect(changed(large)).toEqual([
      'WorkflowTemplate gate lets its container write more than 1Gi outside a volume',
    ]);
    expect(changed((spec) => Object.assign(spec, { volumeClaimGC: undefined }))).toEqual([
      'WorkflowTemplate gate keeps its claims when it fails: its volumeClaimGC.strategy must be OnWorkflowCompletion',
    ]);
    const defaulting = objectOf(`
      kind: LimitRange
      metadata: { name: files, namespace: ci }
      spec: { limits: [{ type: Container, max: { ephemeral-storage: 1Gi } }] }
    `);
    expect(unitProblems({ objects: [...objects, defaulting] }, unit, placement)).toEqual([
      'LimitRange files gives a container that names no limit on its own files one, so none is refused',
    ]);
    const another = objectOf(`
      kind: PersistentVolumeClaim
      metadata: { name: other, namespace: ci }
      spec: { storageClassName: local-path }
    `);
    expect(unitProblems({ objects: [...objects, another] }, unit, placement)).toEqual([
      `PersistentVolumeClaim other claims a volume of the storage class local-path: ${own}`,
    ]);
    const withoutDisk = objects.filter(({ kind }) => kind !== 'StorageClass');
    expect(unitProblems({ objects: withoutDisk }, unit, placement)).toEqual([
      "Namespace ci has no storage class of CI's disk: its claims would lie on the disk prod writes to",
    ]);
  },
  renderTimeout,
);

test(
  '[p20] the delivery unit keeps what it deployed everywhere but on dev0',
  async () => {
    const placement = readPlacement();
    const unit = { kind: 'platform', name: deliveryUnit } as const;
    const rendered = await render(join(cluster, 'platform', deliveryUnit));
    expect(unitProblems(rendered, unit, placement)).toEqual([]);
    const objects = 'objects' in rendered ? rendered.objects : [];
    const sets = new Map(
      objects
        .filter(({ kind }) => kind === 'ApplicationSet')
        .map((set) => [textOf(fieldOf(set, 'metadata', 'name')), set]),
    );
    expect([...sets.keys()].sort()).toEqual([...environments].sort());
    /**
     * The unit's set named `name` as `changes` leave it; prod's under another name, such as the
     * platform, whose set the role argocd makes with prod's settings.
     */
    const setOf = (name: string, ...changes: readonly ((spec: Fields) => Fields)[]): Fields => {
      const set = sets.get(name) ?? sets.get('prod') ?? {};
      return {
        ...set,
        metadata: { name, namespace: argocdNamespace() },
        spec: changes.reduce((changed, change) => change(changed), fieldsOf(set, 'spec')),
      };
    };
    const withSyncPolicy =
      (policy: Fields) =>
      (spec: Fields): Fields => ({
        ...spec,
        syncPolicy: { ...fieldsOf(spec, 'syncPolicy'), ...policy },
      });
    const withoutIgnored = (spec: Fields): Fields =>
      Object.fromEntries(
        Object.entries(spec).filter(([key]) => key !== 'ignoreApplicationDifferences'),
      );
    const writtenOut = (spec: Fields): Fields => ({
      ...spec,
      template: {
        ...fieldsOf(spec, 'template'),
        spec: {
          ...fieldsOf(spec, 'template', 'spec'),
          destination: { server: 'https://kubernetes.default.svc', namespace: 'canary-prod' },
        },
      },
    });
    const problemsOf = (set: Fields) =>
      unitProblems({ objects: [set] }, unit, placement).map((problem) =>
        problem.replace(/:.*$/u, ''),
      );
    const unkept = 'does not keep what it deployed';
    const deleting = 'may delete an Application, so a release file taken away stops its app';
    const unheld = 'would undo the hold of deploy rollback --now';
    const named = 'writes out the cluster it delivers to';
    expect(problemsOf(setOf('platform'))).toEqual([]);
    for (const name of ['prod', 'stag', 'platform']) {
      const set = setOf(name, withSyncPolicy({ preserveResourcesOnDeletion: false }));
      expect([name, problemsOf(set)]).toEqual([name, [`ApplicationSet ${name} ${unkept}`]]);
    }
    for (const name of ['prod', 'platform']) {
      for (const applicationsSync of [undefined, 'sync']) {
        const set = setOf(name, withSyncPolicy({ applicationsSync }));
        expect([name, problemsOf(set)]).toEqual([name, [`ApplicationSet ${name} ${deleting}`]]);
      }
    }
    expect(problemsOf(setOf('stag', withSyncPolicy({ applicationsSync: 'sync' })))).toEqual([]);
    for (const name of [...environments, 'platform']) {
      expect([name, problemsOf(setOf(name, withoutIgnored))]).toEqual([
        name,
        [`ApplicationSet ${name} ${unheld}`],
      ]);
      expect([name, problemsOf(setOf(name, writtenOut))]).toEqual([
        name,
        [`ApplicationSet ${name} ${named}`],
      ]);
    }
    expect(
      problemsOf(setOf('dev0', withSyncPolicy({ preserveResourcesOnDeletion: true }))),
    ).toEqual([
      'ApplicationSet dev0 keeps what it deployed, which deploy dev0 --off relies on deleting',
    ]);
    const project = objects.find((object) => nameOf(object) === 'AppProject prod') ?? {};
    const projectWrittenOut = {
      ...project,
      spec: {
        ...fieldsOf(project, 'spec'),
        destinations: [{ server: 'https://kubernetes.default.svc', namespace: '*-prod' }],
      },
    };
    expect(problemsOf(projectWrittenOut)).toEqual([`AppProject prod ${named}`]);
    expect(problemsOf(setOf('qa'))).toEqual([
      'ApplicationSet qa delivers to no environment the gate knows',
    ]);
  },
  renderTimeout,
);

test(
  '[p20] an app whose environment has no namespace, quota or network policy is refused',
  async () => {
    const rendered = await render(join(fixtures, 'platform', environmentsUnit));
    const objects = 'objects' in rendered ? rendered.objects : [];
    const tree = scratch.createDirectory('puni-cluster-');
    for (const name of ['base', ...environments]) {
      mkdirSync(join(tree, 'apps/stand-in', name), { recursive: true });
    }
    mkdirSync(join(tree, 'releases/prod'), { recursive: true });
    writeFileSync(join(tree, 'releases/prod/stand-in.json'), '{}');
    writeFileSync(join(tree, 'releases/prod/unmade.json'), '{}');
    const named = appEnvironmentsIn(tree);
    expect(named.map(({ source }) => source)).toEqual([
      'apps/stand-in/dev0',
      'apps/stand-in/stag',
      'apps/stand-in/prod',
      'releases/prod/stand-in.json',
      'releases/prod/unmade.json',
    ]);
    const remedy = ': release platform/environments with it first';
    /** The problems of the stand-in's environments, each object as `change` gives it back. */
    const changed = (change: (object: Fields) => Fields | undefined) =>
      environmentProblems(
        objects.map(change).filter((object) => object !== undefined),
        named.filter(({ app }) => app === 'stand-in'),
      );
    const without = (kind: string, namespace: string) => (object: Fields) =>
      object['kind'] === kind &&
      [fieldOf(object, 'metadata', 'namespace'), fieldOf(object, 'metadata', 'name')].includes(
        namespace,
      )
        ? undefined
        : object;
    const partly = (object: Fields) =>
      object['kind'] === 'NetworkPolicy'
        ? { ...object, spec: { podSelector: {}, policyTypes: ['Egress'] } }
        : object;
    expect(changed((object) => object)).toEqual([]);
    expect(environmentProblems(objects, named)).toEqual([
      `releases/prod/unmade.json: unmade-prod has no namespace in platform/environments${remedy}`,
    ]);
    expect(changed(without('Namespace', 'stand-in-dev0'))).toEqual([
      `apps/stand-in/dev0: stand-in-dev0 has no namespace in platform/environments${remedy}`,
    ]);
    expect(changed(without('ResourceQuota', 'stand-in-stag'))).toEqual([
      `apps/stand-in/stag: stand-in-stag has no quota that sets limits.cpu, limits.memory, limits.ephemeral-storage${remedy}`,
    ]);
    const unfenced = (source: string) =>
      `${source}: stand-in-prod has no network policy that holds each of its pods in, both coming and going${remedy}`;
    expect(changed(without('NetworkPolicy', 'stand-in-prod'))).toEqual([
      unfenced('apps/stand-in/prod'),
      unfenced('releases/prod/stand-in.json'),
    ]);
    expect(changed(partly)).toHaveLength(environments.length + 1);
  },
  renderTimeout,
);

/** The networks a fence's way out to the internet leaves closed, as `objects` hold it. */
function networksClosedIn(objects: readonly Fields[], namespace: string): unknown[] {
  return objectsInNamespace(objects, namespace, 'NetworkPolicy').flatMap((policy) =>
    listOf(fieldOf(policy, 'spec', 'egress')).flatMap((rule) =>
      listOf(fieldOf(rule, 'to')).flatMap((peer) => listOf(fieldOf(peer, 'ipBlock', 'except'))),
    ),
  );
}

test(
  "[p20] an app's environment takes images from the registries listed and closes CI's private networks",
  async () => {
    const [environmentsRendered, ci] = await Promise.all([
      render(join(cluster, 'platform', environmentsUnit)),
      render(join(cluster, 'platform/ci')),
    ]);
    const objects = 'objects' in environmentsRendered ? environmentsRendered.objects : [];
    const policy = objects.find(
      (object) => nameOf(object) === 'ValidatingAdmissionPolicy app-pods',
    );
    const variable = listOf(fieldOf(policy, 'spec', 'variables')).find(
      (one) => fieldOf(one, 'name') === 'registries',
    );
    const listed = (readJson('registries.json') as Registries).apps;
    expect(textOf(fieldOf(variable, 'expression'))).toBe(
      JSON.stringify(listed).replaceAll('"', "'"),
    );
    const closedByCi = networksClosedIn('objects' in ci ? ci.objects : [], 'ci');
    expect(closedByCi).not.toEqual([]);
    for (const environment of environments) {
      expect([environment, networksClosedIn(objects, `canary-${environment}`)]).toEqual([
        environment,
        closedByCi,
      ]);
    }
  },
  renderTimeout,
);

test(
  '[p20] Argo Workflows runs its kept install as locked, each image by its digest',
  async () => {
    const unit = join(cluster, 'platform/argo-workflows');
    const lockFile = join(unit, 'install.lock.json');
    expect(existsSync(lockFile)).toBe(true);
    if (!existsSync(lockFile)) return;
    const lock = JSON.parse(readFileSync(lockFile, 'utf8')) as {
      manifest: string;
      checksum: string;
    };
    const kept = readFileSync(join(unit, lock.manifest));
    const checksum = `sha256:${new Bun.CryptoHasher('sha256').update(kept).digest('hex')}`;
    expect(checksum).toBe(lock.checksum);
    const rendered = await render(unit);
    const images = ('objects' in rendered ? rendered.objects : []).flatMap(imagesOf);
    expect(images.map(repositoryOf).sort()).toEqual([
      'quay.io/argoproj/argocli',
      'quay.io/argoproj/argoexec',
      'quay.io/argoproj/workflow-controller',
    ]);
    const byTag = objectOf(`
      kind: ConfigMap
      metadata: { name: workflow-controller-configmap, namespace: argo-workflows }
      data:
        executor: |
          image: quay.io/argoproj/argoexec:v4.1.7
    `);
    expect(imageProblems(byTag, { kind: 'platform', name: 'argo-workflows' })).toEqual([
      'runs quay.io/argoproj/argoexec:v4.1.7, which names no digest',
    ]);
  },
  renderTimeout,
);

test('[p20] a unit of the platform may ask for a token of a service account, and holds no secret', () => {
  const unit = { kind: 'platform', name: 'ci' } as const;
  const request = {
    kind: 'Secret',
    metadata: { name: 'executor.service-account-token', namespace: 'ci' },
    type: 'kubernetes.io/service-account-token',
  };
  expect(kindProblems(request, unit)).toEqual([]);
  for (const held of ['data: { token: eA== }', 'stringData: { token: x }']) {
    expect(kindProblems({ ...request, ...objectOf(held) }, unit).join()).toStartWith(
      'stands in a public repository',
    );
  }
  expect(kindProblems({ ...request, type: 'Opaque' }, unit).join()).toStartWith(
    'stands in a public repository',
  );
});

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
