#!/usr/bin/env bun
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { testVmRoot } from '../vm-root';
import {
  at,
  awaitApplication,
  awaitDelivery,
  clusterDirectory,
  commitOnRemote,
  deliverUnit,
  gitOnRemote,
  jsonOnVm,
  kubectl,
  onVm,
  podsOf,
  readPlacement,
  remoteUrl,
  removeUnits,
  throwawayRemote,
  until,
} from './cluster';
import {
  awaitStandInApplication,
  digestOf,
  proveDev0AsDelivery,
  refreshSet,
  releaseOf,
  writeDeployBranch,
} from './delivery-dev0';

/**
 * The scenario "delivery", on a plat test VM that a full apply converged, whose set platform reads
 * a throwaway remote of the tested commit's infra/cluster. The scenario writes that remote as
 * merges and CI would: the stand-in app of infra/cluster/fixtures at two commits, each on its own
 * public image by digest, and the delivery unit with its named values naming the remote; release
 * files of the platform for the delivery unit and of prod for the older commit; and, by hand as
 * 040.4 writes it later, the branch deploy/stag with a release of the newer one.
 *
 * With no deploy branch yet stag and dev0 run nothing, prod runs and the unit is healthy, synced
 * as the platform's account; stag and prod run their own commit's manifests and image, made as each
 * namespace's account delivery; a release to dev0 that asks beyond its namespace is refused by the
 * cluster to that account; a release file of prod taken away leaves its
 * Application; each set of prod, stag and the platform, removed, leaves what it deployed running
 * and, put back, takes it over and changes nothing; and each, made with preserveResourcesOnDeletion
 * off, takes what it deployed away when it is removed.
 */

type Check = (claim: string, held: boolean, detail?: string) => void;
type Environment = 'dev0' | 'stag' | 'prod';
/** An ApplicationSet that the scenario removes: of an environment, or the set platform. */
type SetName = Environment | 'platform';

const namespace = 'argocd';
const app = 'stand-in';
const environments: readonly Environment[] = ['dev0', 'stag', 'prod'];
const ofApp = (environment: Environment) => `${app}-${environment}`;
/** The units that make the stand-in's namespaces, delivered as 020.3's scenario does. */
const units = {
  environments: 'infra/cluster/platform/environments',
  'environments-stand-in': 'infra/cluster/fixtures/platform/environments/stand-in',
} as const;
/** The Application the set platform makes for the released delivery unit, and what it makes. */
const deliveryApplication = 'platform-delivery';
const deliveryObjects = ['applicationset', 'appproject'].flatMap((kind) =>
  environments.map((environment) => `${kind}/${environment}`),
);
/** An older image of the stand-in's own, by digest, which the older commit runs. */
const olderImage =
  'docker.io/traefik/whoami:v1.10.4@sha256:1699d99cb4b9acc17f74ca670b3d8d0b7ba27c948b3445f0593b58ebece92f04';
/** The finalizer by which deleting an Application deletes what it deployed. */
const finalizer = 'resources-finalizer.argocd.argoproj.io';
const prodRelease = `infra/cluster/releases/prod/${app}.json`;

/** The image of the stand-in as infra/cluster/fixtures has it, which the newer commit runs. */
function newerImage(): string {
  const file = resolve(clusterDirectory(), `fixtures/apps/${app}/base/deployment.yaml`);
  const image = /^\s*image:\s*(\S+@sha256:[0-9a-f]{64})\s*$/mu.exec(readFileSync(file, 'utf8'));
  if (image?.[1] === undefined) throw new Error(`${file} names no image by digest`);
  return image[1];
}

const listOf = (value: unknown): readonly unknown[] => (Array.isArray(value) ? value : []);

/** Writes `file` on the remote's main with `text`, or takes it away when `text` is empty. */
const writeOnMain = (vm: string, file: string, text: string): string =>
  commitOnRemote(
    vm,
    `${text ? 'write' : 'take away'} ${file}`,
    'if [ -n "$2" ]; then mkdir -p "$(dirname "$1")" && printf %s "$2" >"$1"; else rm "$1"; fi',
    file,
    text,
  );

const argocd = (vm: string, ...args: string[]) => kubectl(vm, '--namespace', namespace, ...args);
const jsonOf = (vm: string, object: string) =>
  jsonOnVm(vm, '--namespace', namespace, 'get', object);
const exists = (vm: string, object: string) =>
  argocd(vm, 'get', object, '--ignore-not-found', '-o', 'name') !== '';

/** What the stand-in of `environment` runs: its Deployment's generation and image, and its pods. */
function runningIn(vm: string, environment: Environment): string {
  const get = ['--namespace', ofApp(environment), 'get', 'deployment', app, '--ignore-not-found'];
  const found = kubectl(vm, ...get, '-o', 'json');
  if (found === '') return 'nothing';
  const deployment: unknown = JSON.parse(found);
  const image = String(at(deployment, 'spec', 'template', 'spec', 'containers', 0, 'image'));
  const pods = podsOf(vm, ofApp(environment), `app.kubernetes.io/name=${app}`);
  const generation = String(at(deployment, 'metadata', 'generation'));
  return [`generation ${generation}`, image, ...pods].join(' ');
}

/**
 * What the set delivers: the stand-in of its environment, or for the platform the uid of each of
 * the delivery unit's objects; 'nothing' where all of it is gone.
 */
function deliveredBy(vm: string, set: SetName): string {
  if (set !== 'platform') return runningIn(vm, set);
  const uids = deliveryObjects.map((object) =>
    argocd(vm, 'get', object, '--ignore-not-found', '-o', 'jsonpath={.metadata.uid}'),
  );
  return uids.every((uid) => uid === '') ? 'nothing' : uids.join(' ');
}

/** Whether the stand-in of prod and of stag each answers /health at its pod, from the server. */
const prodAndStagAnswer = (vm: string) =>
  (['prod', 'stag'] as const).every((environment) => {
    const address = kubectl(
      ...[vm, '--namespace', ofApp(environment), 'get', 'pods'],
      ...['-l', `app.kubernetes.io/name=${app}`, '-o', 'jsonpath={.items[0].status.podIP}'],
    );
    const curl = ['curl', '-sf', '-m', '5', '-o', '/dev/null', `http://${address}:3000/health`];
    return address !== '' && testVmRoot(vm, curl).exitCode === 0;
  });

/** The Applications that the ApplicationSet `name` owns. */
const ownedBy = (vm: string, name: string): readonly string[] =>
  argocd(
    ...[vm, 'get', 'applications', '-o'],
    'jsonpath={range .items[*]}{.metadata.name} {.metadata.ownerReferences[0].name}{"\\n"}{end}',
  )
    .split('\n')
    .map((line) => line.trim().split(' '))
    .filter(([, owner]) => owner === name)
    .map(([application = '']) => application);

/** An ApplicationSet as it stood, to make again: its name, annotations and spec. */
type SavedSet = Readonly<Record<string, unknown>>;

function saveSet(vm: string, name: string): SavedSet {
  const set = jsonOf(vm, `applicationset/${name}`);
  const metadata = { name, namespace, annotations: at(set, 'metadata', 'annotations') ?? {} };
  return {
    apiVersion: at(set, 'apiVersion'),
    kind: at(set, 'kind'),
    metadata,
    spec: at(set, 'spec'),
  };
}

/**
 * Makes a set as `saved` has it, server-side as the role argocd applies the set platform, with
 * preserveResourcesOnDeletion as `keeping` says.
 */
function makeSet(vm: string, saved: SavedSet, keeping: 'keeping' | 'not keeping'): void {
  const spec: unknown = JSON.parse(JSON.stringify(at(saved, 'spec') ?? {}));
  const syncPolicy = { ...(at(spec, 'syncPolicy') ?? {}) };
  const preserveResourcesOnDeletion = keeping === 'keeping';
  const set = {
    ...saved,
    spec: { ...(spec ?? {}), syncPolicy: { ...syncPolicy, preserveResourcesOnDeletion } },
  };
  const apply = 'kubectl apply --server-side --force-conflicts --field-manager=puni-argocd -f -';
  onVm(vm, [
    'bash',
    '-c',
    `printf %s "$1" | /usr/local/bin/k3s ${apply}`,
    'apply',
    JSON.stringify(set),
  ]);
}

/** Removes the set `name`; whether the Applications it made went with it. */
async function removeSet(vm: string, name: string): Promise<boolean> {
  const owned = ownedBy(vm, name);
  argocd(vm, 'delete', 'applicationset', name, '--wait=true');
  return until(240, () => owned.every((application) => !exists(vm, `application/${application}`)));
}

/**
 * Gives the delivery unit's Application the automatic sync of the set platform, or none, so a set
 * it delivered stays removed. Nothing but a converge heals the set platform.
 */
async function syncDelivery(
  vm: string,
  platform: SavedSet,
  sync: 'automatic' | 'paused',
): Promise<void> {
  const automatic = sync === 'automatic';
  const original = at(platform, 'spec', 'template', 'spec', 'syncPolicy');
  const syncPolicy = automatic ? original : { automated: null };
  const patch = JSON.stringify({ spec: { template: { spec: { syncPolicy } } } });
  argocd(vm, 'patch', 'applicationset', 'platform', '--type', 'merge', '--patch', patch);
  const automated = () =>
    at(jsonOf(vm, `application/${deliveryApplication}`), 'spec', 'syncPolicy', 'automated');
  if (!(await until(120, () => (automated() !== undefined) === automatic))) {
    throw new Error(`${deliveryApplication} did not take the sync of the set platform`);
  }
}

/**
 * Waits for the set of `environment`, which the delivery unit's Application makes again where it
 * is gone, and for the stand-in's Application of `environment` to be synced and healthy.
 */
async function awaitStandIn(vm: string, environment: Environment): Promise<string> {
  const refresh = 'argocd.argoproj.io/refresh';
  const asked = () =>
    at(jsonOf(vm, `application/${deliveryApplication}`), 'metadata', 'annotations', refresh);
  const made = await until(300, () => {
    if (exists(vm, `applicationset/${environment}`)) return true;
    if (asked() === undefined) {
      argocd(
        vm,
        'annotate',
        'application',
        deliveryApplication,
        '--overwrite',
        `${refresh}=normal`,
      );
    }
    return false;
  });
  if (!made) return `no ApplicationSet ${environment}`;
  await refreshSet(vm, environment);
  return awaitStandInApplication(vm, ofApp(environment), 600);
}

/** Writes the remote's two commits of the stand-in; the older and the newer. */
function writeStandIn(vm: string): { readonly older: string; readonly newer: string } {
  const tar = Bun.spawnSync(['tar', '-czf', '-', '-C', `${clusterDirectory()}/fixtures/apps`, app]);
  if (tar.exitCode !== 0) throw new Error(`tar of the stand-in app exited ${String(tar.exitCode)}`);
  const deployment = `infra/cluster/apps/${app}/base/deployment.yaml`;
  const values = 'infra/cluster/platform/delivery/values.yaml';
  const archive = Buffer.from(tar.stdout).toString('base64');
  const script = [
    `printf %s "$4" | base64 -d | tar -xz -C infra/cluster/apps && sed -i "s#$2#$3#" ${deployment}`,
    `grep -q "$3" ${deployment} && sed -i -E "s#^(  (units|deployBranches): ).*#\\1$1#" ${values}`,
    `[ "$(grep -c "^  [a-zA-Z]*: $1$" ${values})" = 2 ]`,
  ].join('\n');
  const message = 'the stand-in on its older image, and the delivery unit reading this remote';
  const older = commitOnRemote(vm, message, script, remoteUrl, newerImage(), olderImage, archive);
  const toNewer = `sed -i "s#$1#$2#" ${deployment}`;
  const newer = commitOnRemote(
    vm,
    'the stand-in on its newer image',
    toNewer,
    olderImage,
    newerImage(),
  );
  return { older, newer };
}

/** The first line of evidence, and the fourth, which comes first in time. */
async function proveReleases(vm: string, check: Check): Promise<void> {
  const { older, newer } = writeStandIn(vm);
  writeOnMain(vm, 'infra/cluster/releases/platform/delivery.json', releaseOf(vm, newer));
  writeOnMain(vm, prodRelease, releaseOf(vm, older, olderImage));
  await refreshSet(vm, 'platform');
  const delivered = await awaitApplication(vm, deliveryApplication, 600);
  check(
    'the set platform delivers the released delivery unit, healthy with no deploy branch',
    delivered === '',
    delivered,
  );
  const prod = await awaitStandIn(vm, 'prod');
  check("the set prod runs prod's release of the stand-in", prod === '', prod);
  const before = runningIn(vm, 'prod');
  for (const name of ['stag', 'dev0']) {
    await refreshSet(vm, name);
    check(`with no branch deploy/${name}, ${name} runs nothing`, ownedBy(vm, name).length === 0);
  }
  const untouched = runningIn(vm, 'prod');
  check('with no deploy branch, prod is not touched', untouched === before, untouched);
  writeDeployBranch(vm, 'deploy/stag', { [`${app}.json`]: releaseOf(vm, newer, newerImage()) });
  const stag = await awaitStandIn(vm, 'stag');
  check("the set stag runs deploy/stag's release of the stand-in", stag === '', stag);
  for (const [environment, commit, image] of [
    ['prod', older, olderImage],
    ['stag', newer, newerImage()],
  ] as const) {
    const source = at(jsonOf(vm, `application/${ofApp(environment)}`), 'spec', 'source');
    const revision = String(at(source, 'targetRevision'));
    check(`${environment} runs the manifests of its own commit`, revision === commit, revision);
    const images = JSON.stringify(at(source, 'kustomize', 'images'));
    const named = images.includes(digestOf(image));
    check(`${environment}'s Application names its release's digest`, named, images);
    const running = runningIn(vm, environment);
    check(`${environment} runs its own commit's image`, running.includes(` ${image} `), running);
  }
}

/** The third line of evidence: a release file of prod taken away leaves its Application. */
async function proveProdKept(vm: string, check: Check): Promise<void> {
  const release = `${gitOnRemote(vm, 'show', `main:${prodRelease}`)}\n`;
  const before = runningIn(vm, 'prod');
  writeOnMain(vm, prodRelease, '');
  await refreshSet(vm, 'prod');
  await Bun.sleep(20_000);
  const kept = exists(vm, `application/${ofApp('prod')}`);
  check('with its release file taken away the Application of prod stays', kept);
  const running = runningIn(vm, 'prod');
  check('and prod runs on as it did', running === before && prodAndStagAnswer(vm), running);
  writeOnMain(vm, prodRelease, release);
  await refreshSet(vm, 'prod');
}

/**
 * The second line of evidence for `set`, or that line seen failing with `keeping` off. The set is
 * removed while nothing makes it again, and what it delivered answers on; with `keeping` off it is
 * first made again without preserveResourcesOnDeletion, takes what runs over and, removed, takes
 * it away. Put back as it was, it takes what runs over and, keeping, changes nothing.
 */
async function removeAndPutBack(
  vm: string,
  set: SetName,
  platform: SavedSet,
  keeping: 'keeping' | 'not keeping',
  check: Check,
): Promise<void> {
  const application = set === 'platform' ? deliveryApplication : ofApp(set);
  const before = deliveredBy(vm, set);
  const running = environments.map((environment) => runningIn(vm, environment)).join();
  if (set !== 'platform') await syncDelivery(vm, platform, 'paused');
  try {
    if (keeping === 'not keeping') {
      const saved = set === 'platform' ? platform : saveSet(vm, set);
      await removeSet(vm, set);
      makeSet(vm, saved, 'not keeping');
      await refreshSet(vm, set);
      const synced =
        set === 'platform'
          ? await awaitApplication(vm, application, 600)
          : await awaitStandInApplication(vm, application, 600);
      const found = jsonOf(vm, `application/${application}`);
      const marked = listOf(at(found, 'metadata', 'finalizers')).includes(finalizer);
      const claim = `with the setting off the set ${set} takes what runs over, to delete it with ${application}`;
      check(claim, synced === '' && marked, synced);
    }
    check(`the set ${set} removed takes ${application} with it`, await removeSet(vm, set));
    if (keeping === 'keeping') {
      await Bun.sleep(10_000);
      const after = deliveredBy(vm, set);
      const claim = `with the set ${set} removed what it delivered stays, and answers`;
      check(claim, after === before && prodAndStagAnswer(vm), after);
    } else {
      const taken = await until(240, () => deliveredBy(vm, set) === 'nothing');
      check(`with the setting off, the set ${set} removed takes what it delivered away`, taken);
    }
  } finally {
    if (set === 'platform') makeSet(vm, platform, 'keeping');
    else await syncDelivery(vm, platform, 'automatic');
  }
  if (set === 'platform') await refreshSet(vm, 'platform');
  const back =
    set === 'platform' ? await awaitApplication(vm, application, 600) : await awaitStandIn(vm, set);
  check(`the set ${set} put back takes what it delivers over`, back === '', back);
  if (keeping === 'keeping') {
    const after = environments.map((environment) => runningIn(vm, environment)).join();
    const unchanged = deliveredBy(vm, set) === before && after === running;
    check('and changes nothing', unchanged, `${running} became ${after}`);
  } else if (set === 'platform') {
    for (const environment of ['prod', 'stag'] as const) {
      const again = await awaitStandIn(vm, environment);
      check(`and the set ${environment} takes its stand-in over again`, again === '', again);
    }
  }
}

/**
 * Takes away what the scenario made: the release files on the remote first, so the set platform
 * makes nothing again, then the delivery unit's Application, so nothing makes its sets again, then
 * its sets, projects and Applications, which keep what they deployed, then the units that made the
 * namespaces, which take the stand-in with them.
 */
async function removeDelivery(vm: string, platform: SavedSet, made: () => string[]): Promise<void> {
  const root = (...args: string[]) => testVmRoot(vm, ['/usr/local/bin/k3s', 'kubectl', ...args]);
  const remove = (...objects: string[]) =>
    root('--namespace', namespace, 'delete', ...objects, '--ignore-not-found', '--wait=true');
  makeSet(vm, platform, 'keeping');
  try {
    commitOnRemote(vm, 'take the releases away', 'rm -rf infra/cluster/releases');
    await refreshSet(vm, 'platform');
  } finally {
    remove(`application/${deliveryApplication}`);
    remove(
      ...deliveryObjects,
      ...environments.map((environment) => `application/${ofApp(environment)}`),
    );
    removeUnits(vm, Object.keys(units));
    const left = made();
    if (left.length > 0) root('delete', 'namespace', ...left, '--ignore-not-found', '--wait=true');
  }
}

async function prove(vm: string): Promise<number> {
  if (!/^t\d+plat\d+$/u.test(vm)) throw new Error('name a disposable plat VM');
  let failures = 0;
  const check: Check = (claim, held, detail = '') => {
    console.log(`  ${held ? 'ok' : 'FAILED'}: ${claim}${held || !detail ? '' : ` (${detail})`}`);
    if (!held) failures += 1;
  };
  const reads = at(
    jsonOf(vm, 'applicationset/platform'),
    'spec',
    'generators',
    0,
    'git',
    'repoURL',
  );
  if (reads !== remoteUrl) {
    throw new Error(
      `the set platform reads ${String(reads)}, not the throwaway remote ${remoteUrl}: the plat test vars give it as argocd_repository`,
    );
  }
  // Without it the controller makes every object as itself, and nothing here proves delivery's.
  const impersonation = 'jsonpath={.data.application\\.sync\\.impersonation\\.enabled}';
  if (argocd(vm, 'get', 'configmap', 'argocd-cm', '-o', impersonation) !== 'true') {
    throw new Error('Argo CD does not impersonate: the role argocd sets it in argocd-cm');
  }
  const platform = saveSet(vm, 'platform');
  const selector = `${readPlacement().namespaceLabel} in (${environments.join(',')})`;
  const namespaces = () =>
    kubectl(vm, 'get', 'namespaces', '-l', selector, '-o', 'jsonpath={.items[*].metadata.name}')
      .split(/\s+/u)
      .filter((name) => name !== '');
  const before = new Set(namespaces());
  const remote = await throwawayRemote(vm);
  try {
    for (const [unit, path] of Object.entries(units)) {
      deliverUnit(vm, unit, path);
      const unsynced = await awaitDelivery(vm, unit, 600);
      check(`Argo CD syncs ${path}, and it is healthy`, unsynced === '', unsynced);
    }
    await proveReleases(vm, check);
    await proveDev0AsDelivery(vm, app, newerImage(), check);
    await proveProdKept(vm, check);
    for (const keeping of ['keeping', 'not keeping'] as const) {
      for (const set of ['prod', 'stag', 'platform'] as const) {
        await removeAndPutBack(vm, set, platform, keeping, check);
      }
    }
  } finally {
    try {
      await removeDelivery(vm, platform, () => namespaces().filter((name) => !before.has(name)));
    } finally {
      remote.close();
    }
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
