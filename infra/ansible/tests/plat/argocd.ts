#!/usr/bin/env bun
import { testVmRoot } from '../vm-root';
import { applyOnVm, at, kubectl, remoteUrl, throwawayRemote, until } from './cluster';

/**
 * The scenario of Argo CD's dashboard and its set platform, on a plat test VM that a full apply
 * converged. The set reads a throwaway remote of the tested commit's infra/cluster and, until the
 * platform has a release file, finds nothing to deploy. Then, on an Application made for it, the
 * viewer logs in, reads it and is refused its sync, and admin cannot log in, though its own
 * password is given. No password leaves the VM: each is read and sent there.
 */

const namespace = 'argocd';
const application = 'puni-scenario-viewer';

/** The HTTP status of each step of a login and its calls, run on the VM against Argo CD's API. */
function statusesOnVm(vm: string): Readonly<Record<string, string>> {
  const script = [
    'set -o pipefail',
    'k() { /usr/local/bin/k3s kubectl --namespace "$1" "${@:2}"; }',
    'url="https://$(k argocd get service argocd-server -o \'jsonpath={.spec.clusterIP}\')/api/v1"',
    'post() { curl -sk --max-time 10 -H "Content-Type: application/json" --data @- "$@"; }',
    'body() { printf \'{"username":"%s","password":"%s"}\' "$1" "$2"; }',
    "viewer=$(k argocd get secret puni-argocd-viewer -o 'jsonpath={.data.password}' | base64 -d) || exit 3",
    'login=$(body viewer "$viewer" | post -w \'\\n%{http_code}\' "$url/session")',
    'echo "viewer-login $(printf "%s" "$login" | tail -n 1)"',
    'token=$(printf "%s" "$login" | head -n 1 | sed -n \'s/.*"token":"\\([^"]*\\)".*/\\1/p\')',
    'auth="Authorization: Bearer $token"',
    `echo "viewer-reads $(curl -sk --max-time 10 -H "$auth" -o /dev/null -w '%{http_code}' "$url/applications/${application}")"`,
    `echo "viewer-sync $(printf '{"name":"${application}"}' | post -H "$auth" -o /dev/null -w '%{http_code}' "$url/applications/${application}/sync")"`,
    // Admin's own first password, where Argo CD made one; any other where it made none.
    "admin=$(k argocd get secret argocd-initial-admin-secret --ignore-not-found -o 'jsonpath={.data.password}' | base64 -d)",
    'echo "admin-login $(body admin "${admin:-not-the-password}" | post -o /dev/null -w \'%{http_code}\' "$url/session")"',
  ].join('\n');
  const child = testVmRoot(vm, ['bash', '-c', script]);
  if (child.exitCode !== 0) {
    throw new Error(`the calls to Argo CD's API on ${vm} exited ${String(child.exitCode)}`);
  }
  return Object.fromEntries(
    child.stdout
      .toString()
      .trim()
      .split('\n')
      .map((line) => {
        const [step = '', status = ''] = line.split(' ');
        return [step, status] as const;
      }),
  );
}

async function prove(vm: string): Promise<number> {
  if (!/^t\d+plat\d+$/u.test(vm)) throw new Error('name a disposable plat VM');
  let failures = 0;
  const check = (claim: string, held: boolean, detail = '') => {
    console.log(
      `  ${held ? 'ok' : 'FAILED'}: ${claim}${held || detail === '' ? '' : ` (${detail})`}`,
    );
    if (!held) failures += 1;
  };
  const set = () =>
    JSON.parse(
      kubectl(vm, '--namespace', namespace, 'get', 'applicationset', 'platform', '-o', 'json'),
    ) as unknown;
  const reads = at(set(), 'spec', 'generators', 0, 'git', 'repoURL');
  if (reads !== remoteUrl) {
    throw new Error(
      `the set platform reads ${String(reads)}, not the throwaway remote ${remoteUrl}: the plat test vars give it as argocd_repository`,
    );
  }
  const remote = await throwawayRemote(vm);
  try {
    // Argo CD's first read of a remote just made can outlast its deadline, and it retries an
    // erring set only minutes later; so the set is asked to refresh again each time it has taken
    // the last ask, which it does by dropping the annotation, while its error stands.
    const refresh = 'argocd.argoproj.io/application-set-refresh';
    const askRefresh = () =>
      kubectl(
        ...[vm, '--namespace', namespace, 'annotate', 'applicationset', 'platform'],
        ...['--overwrite', `${refresh}=true`],
      );
    askRefresh();
    const condition = (type: string, key = 'status') => {
      const conditions = at(set(), 'status', 'conditions');
      const found = (Array.isArray(conditions) ? (conditions as unknown[]) : []).find(
        (one) => at(one, 'type') === type,
      );
      return at(found, key);
    };
    const message = (type: string) => condition(type, 'message');
    const generated = await until(240, () => {
      if (condition('ErrorOccurred') === 'False' && condition('ParametersGenerated') === 'True') {
        return true;
      }
      if (at(set(), 'metadata', 'annotations', refresh) === undefined) askRefresh();
      return false;
    });
    check(
      'the set platform reads the release files of the remote without an error',
      generated,
      `ErrorOccurred ${String(condition('ErrorOccurred'))}, ParametersGenerated ${String(condition('ParametersGenerated'))}: ${String(message('ErrorOccurred'))}`,
    );
    const owned = kubectl(
      ...[vm, '--namespace', namespace, 'get', 'applications', '-o'],
      'jsonpath={range .items[*]}{.metadata.ownerReferences[0].name}{"\\n"}{end}',
    )
      .split('\n')
      .filter((owner) => owner === 'platform');
    check(
      'the set platform finds nothing to deploy, as no platform unit is released',
      owned.length === 0,
    );

    const destination = at(set(), 'spec', 'template', 'spec', 'destination', 'server');
    applyOnVm(vm, {
      apiVersion: 'argoproj.io/v1alpha1',
      kind: 'Application',
      metadata: { name: application, namespace },
      spec: {
        project: 'platform',
        source: { repoURL: remoteUrl, targetRevision: 'main', path: 'infra/cluster' },
        destination: { server: destination, namespace: 'puni-scenario' },
      },
    });
    const statuses = statusesOnVm(vm);
    check('the viewer logs in', statuses['viewer-login'] === '200', statuses['viewer-login']);
    check(
      'the viewer reads an Application',
      statuses['viewer-reads'] === '200',
      statuses['viewer-reads'],
    );
    check(
      'the viewer is refused its sync',
      statuses['viewer-sync'] === '403',
      statuses['viewer-sync'],
    );
    check(
      'admin cannot log in, even by its own password',
      statuses['admin-login'] === '401',
      statuses['admin-login'],
    );
  } finally {
    testVmRoot(vm, [
      ...['/usr/local/bin/k3s', 'kubectl', '--namespace', namespace, 'delete', 'application'],
      ...[application, '--ignore-not-found', '--wait=true'],
    ]);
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
