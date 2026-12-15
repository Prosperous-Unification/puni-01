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
 */
export async function proveDev0AsDelivery(vm: string, app: string, check: Check): Promise<void> {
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
  writeDeployBranch(vm, 'deploy/dev0', { [`${app}.json`]: releaseOf(vm, commit) });
  await refreshSet(vm, 'dev0');
  const refresh = 'argocd.argoproj.io/refresh';
  let operation: unknown;
  await until(600, () => {
    const found = applicationOf(vm, own);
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
  const messages = [operation, ...(Array.isArray(resources) ? (resources as unknown[]) : [])].map(
    (one) => {
      const message = at(one, 'message');
      return typeof message === 'string' ? message : '';
    },
  );
  const user = `system:serviceaccount:${own}:delivery`;
  for (const [what, needle] of [
    ['a claim', 'persistentvolumeclaims'],
    [`an object in ${elsewhere}`, `namespace "${elsewhere}"`],
  ] as const) {
    const held = messages.some((message) => message.includes(user) && message.includes(needle));
    const said = JSON.stringify(operation ?? `no operation of ${own}`);
    check(`the cluster refuses ${what} to dev0's ${app}, made as ${user}`, held, said);
  }
  const claims = kubectl(vm, '--namespace', own, 'get', 'persistentvolumeclaims', '-o', 'name');
  check(`and dev0's ${app} holds no claim`, claims === '', claims);
  writeDeployBranch(vm, 'deploy/dev0', {});
  await refreshSet(vm, 'dev0');
  const gone = await until(300, () => applicationOf(vm, own) === undefined);
  check(`with its release taken away the set dev0 takes ${own} away`, gone);
}
