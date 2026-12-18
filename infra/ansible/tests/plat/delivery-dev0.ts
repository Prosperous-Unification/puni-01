import { testVmRoot } from '../vm-root';
import { at, commitOnRemote, gitOnRemote, jsonOnVm, kubectl, onRemote, until } from './cluster';

/**
 * What the scenario "delivery" writes to its throwaway remote as CI and 040.4 would, and its proof
 * that Argo CD makes an app of dev0 as the account delivery of the app's namespace: a release whose
 * overlay asks for a claim and for an object in another namespace of dev0, both of which the
 * project dev0 allows, is refused by the cluster at sync, naming that account.
 */

type Check = (claim: string, held: boolean, detail?: string) => void;

const namespace = 'argocd';

export const digestOf = (image: string) => image.slice(image.indexOf('@') + 1);

/** A release file: the commit whose manifests run, its version, and its image's digest if any. */
export function releaseOf(vm: string, commit: string, image?: string): string {
  const seconds = Number(gitOnRemote(vm, 'show', '-s', '--format=%ct', commit));
  const date = new Date(seconds * 1000).toISOString().slice(0, 10).replaceAll('-', '.');
  const digest = image === undefined ? {} : { digest: digestOf(image) };
  return `${JSON.stringify({ commit, version: `${date}-${commit.slice(0, 8)}`, ...digest })}\n`;
}

/**
 * Makes the remote's `branch` hold `files` alone, under releases/, by a commit on what it held, or
 * on no history where it was not there, as CI writes deploy/stag and deploy/dev0; the commit's id.
 */
export function writeDeployBranch(vm: string, branch: string, files: Record<string, string>) {
  const script = String.raw`b=$1; shift; cd "$HOME/puni-01"; l=$(mktemp)
while [ $# -gt 0 ]; do printf '100644 blob %s\t%s\n' "$(printf %s "$2" | git hash-object -w --stdin)" "$1" >>"$l"; shift 2; done
root=$(printf '040000 tree %s\treleases\n' "$(git mktree <"$l")" | git mktree)
p=$(git rev-parse -q --verify "refs/heads/$b" || true)
c=$($GIT commit-tree "$root" ${'$'}{p:+-p "$p"} -m "release to $b") && git update-ref "refs/heads/$b" "$c" && echo "$c"`;
  return onRemote(vm, script, [branch, ...Object.entries(files).flat()]);
}

/** Asks the ApplicationSet `name` to read its generator again, and waits until it has. */
export async function refreshSet(vm: string, name: string): Promise<void> {
  const refresh = 'argocd.argoproj.io/application-set-refresh';
  kubectl(
    vm,
    '--namespace',
    namespace,
    'annotate',
    'applicationset',
    name,
    '--overwrite',
    `${refresh}=true`,
  );
  const annotations = () =>
    at(
      jsonOnVm(vm, '--namespace', namespace, 'get', `applicationset/${name}`),
      'metadata',
      'annotations',
    );
  await until(120, () => at(annotations(), refresh) === undefined);
}

/** The kind, namespace and name of a resource of an Application, as one key. */
const keyOf = (resource: unknown) =>
  ['kind', 'namespace', 'name'].map((field) => String(at(resource, field))).join('/');

/**
 * The health Argo CD gives each resource of the Application `name`, by keyOf, as its read-only
 * viewer reads the Application's resource tree from Argo CD's API: Argo CD 3 keeps it there and
 * no longer on the Application. A string says why it could not be read.
 */
function treeHealthOf(vm: string, name: string): ReadonlyMap<string, string> | string {
  const script = [
    'set -o pipefail',
    'k() { /usr/local/bin/k3s kubectl --namespace "$1" "${@:2}"; }',
    'url="https://$(k argocd get service argocd-server -o \'jsonpath={.spec.clusterIP}\')/api/v1"',
    "viewer=$(k argocd get secret puni-argocd-viewer -o 'jsonpath={.data.password}' | base64 -d) || exit 3",
    'login=$(printf \'{"username":"viewer","password":"%s"}\' "$viewer" | curl -sk --max-time 10 -H "Content-Type: application/json" --data @- "$url/session")',
    'token=$(printf "%s" "$login" | sed -n \'s/.*"token":"\\([^"]*\\)".*/\\1/p\')',
    '[ -n "$token" ] || exit 4',
    'curl -skf --max-time 10 -H "Authorization: Bearer $token" "$url/applications/$1/resource-tree"',
  ].join('\n');
  const read = testVmRoot(vm, ['bash', '-c', script, 'tree', name]);
  if (read.exitCode !== 0)
    return `its resource tree could not be read (exit ${String(read.exitCode)})`;
  const nodes = at(JSON.parse(read.stdout.toString()) as unknown, 'nodes');
  const healths = (Array.isArray(nodes) ? (nodes as unknown[]) : []).map(
    (node) => [keyOf(node), String(at(node, 'health', 'status'))] as const,
  );
  return new Map(healths);
}

/**
 * Why the healths Argo CD gives the resources of a stand-in in namespace `own` do not let its
 * Progressing pass, or '' where they do: its Deployment and its one Ingress, both stand-in, are
 * there, the Ingress is Progressing and every other resource is Healthy. A resource missing from
 * the tree, or graded anything else, keeps it from passing.
 */
export function ingressAloneWaits(
  resources: readonly string[],
  healths: ReadonlyMap<string, string>,
  own: string,
): string {
  const ingress = `Ingress/${own}/stand-in`;
  const ingresses = resources.filter((resource) => resource.startsWith('Ingress/'));
  if (ingresses.join() !== ingress) return `its Ingresses are ${ingresses.join() || 'none'}`;
  if (!resources.includes(`Deployment/${own}/stand-in`)) return 'it has no Deployment stand-in';
  const graded = (resource: string) => healths.get(resource) ?? 'not in the tree';
  const off = resources.filter(
    (resource) => graded(resource) !== (resource === ingress ? 'Progressing' : 'Healthy'),
  );
  return off.map((resource) => `${resource} ${graded(resource)}`).join(', ');
}

/**
 * Why the stand-in's Application `name` does not let Progressing pass, or '' where it may: its
 * Ingress has no address and is alone short of Healthy, as ingressAloneWaits says. Argo CD grades
 * an Ingress healthy only once it has an address, and on the platform server none comes, as k3s's
 * load balancer is off there for Caddy (role k3s_server).
 */
function onlyIngressWaits(vm: string, found: unknown, name: string): string {
  const own = String(at(found, 'spec', 'destination', 'namespace'));
  const managed = at(found, 'status', 'resources');
  const resources = (Array.isArray(managed) ? (managed as unknown[]) : []).map(keyOf);
  const shape = ingressAloneWaits(resources, new Map(), own);
  if (shape.startsWith('its Ingresses') || shape.startsWith('it has no')) return shape;
  const live = jsonOnVm(vm, '--namespace', own, 'get', 'ingress', 'stand-in');
  if (at(live, 'status', 'loadBalancer', 'ingress') !== undefined) {
    return 'its Ingress has an address';
  }
  const healths = treeHealthOf(vm, name);
  return typeof healths === 'string' ? healths : ingressAloneWaits(resources, healths, own);
}

/**
 * What keeps the stand-in's Application `name` from passing, or '' where it is synced, its sync
 * succeeded or none ran (it took over objects already in sync), its health is Healthy, or Progressing as onlyIngressWaits allows, and its app runs:
 * its Deployment ready on its current generation and a pod of it answering /health. Any other
 * health, Degraded, Missing, Suspended or Unknown among them, keeps it from passing.
 */
function standInHeldBack(vm: string, name: string): string {
  const found = applicationOf(vm, name);
  if (found === undefined) return `no Application ${name}`;
  const status = (...keys: string[]) => String(at(found, 'status', ...keys));
  const health = status('health', 'status');
  const phase = status('operationState', 'phase');
  const said = `${status('sync', 'status')} ${health}; operation ${phase}`;
  // An Application made again over objects already in sync takes them over without a sync.
  if (!said.startsWith('Synced ') || !['Succeeded', 'undefined'].includes(phase)) return said;
  if (health !== 'Healthy') {
    const waits = health === 'Progressing' ? onlyIngressWaits(vm, found, name) : 'not Healthy';
    if (waits !== '') return `${said}; ${waits}`;
  }
  const own = String(at(found, 'spec', 'destination', 'namespace'));
  const deployment = jsonOnVm(vm, '--namespace', own, 'get', 'deployment', 'stand-in');
  const count = (...keys: string[]) => Number(at(deployment, 'status', ...keys) ?? 0);
  const ready =
    count('replicas') > 0 &&
    count('readyReplicas') === count('replicas') &&
    count('updatedReplicas') === count('replicas') &&
    at(deployment, 'status', 'observedGeneration') === at(deployment, 'metadata', 'generation');
  if (!ready) return `${said}; its Deployment is not ready`;
  const address = kubectl(
    ...[vm, '--namespace', own, 'get', 'pods', '-l', 'app.kubernetes.io/name=stand-in'],
    ...['--field-selector=status.phase=Running', '-o', 'jsonpath={.items[0].status.podIP}'],
  );
  const curl = ['curl', '-sf', '-m', '5', '-o', '/dev/null', `http://${address}:3000/health`];
  return address !== '' && testVmRoot(vm, curl).exitCode === 0 ? '' : `${said}; it does not answer`;
}

/** Waits up to `seconds` for the stand-in's Application `name` to pass, as standInHeldBack says. */
export async function awaitStandInApplication(
  vm: string,
  name: string,
  seconds: number,
): Promise<string> {
  let last = '';
  const passed = await until(seconds, () => (last = standInHeldBack(vm, name)) === '');
  return passed ? '' : last;
}

/** What the dev0 overlay of `app` asks for beside its own: a claim, and a map in `elsewhere`. */
const refused = (elsewhere: string) =>
  [
    'apiVersion: v1',
    'kind: PersistentVolumeClaim',
    'metadata: { name: refused-claim }',
    'spec: { accessModes: [ReadWriteOnce], resources: { requests: { storage: 1Mi } } }',
    '---',
    'apiVersion: v1',
    'kind: ConfigMap',
    `metadata: { name: refused-elsewhere, namespace: ${elsewhere} }`,
    'data: { made: as-delivery }',
    '',
  ].join('\n');

/** The Application of dev0's stand-in as JSON, or undefined where there is none. */
function applicationOf(vm: string, name: string): unknown {
  const found = kubectl(
    vm,
    '--namespace',
    namespace,
    'get',
    'application',
    name,
    '--ignore-not-found',
    '-o',
    'json',
  );
  return found === '' ? undefined : (JSON.parse(found) as unknown);
}

/**
 * Releases to dev0 a commit whose overlay of `app` asks for a claim and for an object in another
 * namespace of dev0, and sees the cluster refuse both to the account delivery of `app`-dev0, so
 * neither is made; then takes the release away, and the set dev0 takes its Application with it.
 * The release names `image`'s digest, as the set dev0 makes no Application from one without.
 */
export async function proveDev0AsDelivery(
  vm: string,
  app: string,
  image: string,
  check: Check,
): Promise<void> {
  const own = `${app}-dev0`;
  const elsewhere = 'elsewhere-dev0';
  const overlay = `infra/cluster/apps/${app}/dev0`;
  // Without the overlay's namespace each object keeps its own, or takes the Application's.
  const script = [
    `printf %s "$1" >${overlay}/refused.yaml && sed -i '/^namespace:/d' ${overlay}/kustomization.yaml`,
    `sed -i 's#^  - ../base$#  - ../base\\n  - refused.yaml#' ${overlay}/kustomization.yaml`,
    `grep -q '^  - refused.yaml$' ${overlay}/kustomization.yaml`,
  ].join('\n');
  const commit = commitOnRemote(
    vm,
    `dev0 of ${app} asks beyond its namespace`,
    script,
    refused(elsewhere),
  );
  writeDeployBranch(vm, 'deploy/dev0', { [`${app}.json`]: releaseOf(vm, commit, image) });
  await refreshSet(vm, 'dev0');
  const refresh = 'argocd.argoproj.io/refresh';
  let operation: unknown;
  let found: unknown;
  await until(600, () => {
    found = applicationOf(vm, own);
    operation = at(found, 'status', 'operationState');
    if (['Failed', 'Error'].includes(String(at(operation, 'phase')))) return true;
    if (found !== undefined && at(found, 'metadata', 'annotations', refresh) === undefined) {
      kubectl(
        vm,
        '--namespace',
        namespace,
        'annotate',
        'application',
        own,
        '--overwrite',
        `${refresh}=normal`,
      );
    }
    return false;
  });
  const resources = at(operation, 'syncResult', 'resources');
  const conditions = at(found, 'status', 'conditions');
  const listed = (value: unknown) => (Array.isArray(value) ? (value as unknown[]) : []);
  const messages = [operation, ...listed(resources), ...listed(conditions)].map((one) => {
    const message = at(one, 'message');
    return typeof message === 'string' ? message : '';
  });
  const user = `system:serviceaccount:${own}:delivery`;
  for (const [what, needle] of [
    ['a claim', 'persistentvolumeclaims'],
    [`an object in ${elsewhere}`, `namespace "${elsewhere}"`],
  ] as const) {
    const held = messages.some((message) => message.includes(user) && message.includes(needle));
    const state =
      found === undefined
        ? `no Application ${own}`
        : `${String(at(found, 'status', 'sync', 'status'))} ${String(at(found, 'status', 'health', 'status'))}`;
    const said = JSON.stringify({
      state,
      operation: operation ?? null,
      conditions: conditions ?? null,
    });
    check(`the cluster refuses ${what} to dev0's ${app}, made as ${user}`, held, said);
  }
  const claims = kubectl(vm, '--namespace', own, 'get', 'persistentvolumeclaims', '-o', 'name');
  check(`and dev0's ${app} holds no claim`, claims === '', claims);
  writeDeployBranch(vm, 'deploy/dev0', {});
  await refreshSet(vm, 'dev0');
  const gone = await until(300, () => applicationOf(vm, own) === undefined);
  check(`with its release taken away the set dev0 takes ${own} away`, gone);
}
