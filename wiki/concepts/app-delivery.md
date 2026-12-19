---
puni-doc-type: wiki-page
title: App delivery
read-when: shipping an app to the cluster, changing what its unit runs, or meeting a refusal of the unit check
---

# App delivery

An app ships as a unit: the kustomize manifests in `infra/cluster/apps/APP`, with a `base` and one
overlay for each environment, `dev0`, `stag` and `prod`. A unit of the platform, such as one that
makes namespaces, is a directory of `infra/cluster/platform`. `infra/cluster/apps/canary` is the
smallest app; copy it to begin.

## What a unit says

- Its namespace is `APP-ENVIRONMENT`, and the one host it names is `APP.ENVIRONMENT.internal`. A
  public name never stands here, not even in a setting, since this repository is public.
- Its own image is the bare name `APP`. The release file gives the digest, so one commit's manifests
  run with the image built from it. Every other image names its digest, from a registry in
  `infra/cluster/registries.json`.
- Each container sets a limit on `cpu` and `memory`.
- Each pod selects the label of its environment, `puni.dev/capability-ENVIRONMENT`, and tolerates
  `puni.dev/joined`, so the environment can move to another server without a change here.
- It holds no Secret and claims no volume. With a SQLite file it runs one replica with the strategy
  `Recreate`.

A namespace that a platform unit makes names its role in the label `puni.dev/placement`. The quotas of
a role's namespaces add up to at most its share in `infra/cluster/placement.json`.

## Its environments come first

`infra/cluster/platform/environments` makes each `APP-ENVIRONMENT` with its quota, limits, the
restricted pod policy, a network policy that lets in Traefik alone, and the account `delivery`. So a
new app starts with its directory under that unit's `apps`, as canary's, and a release of the unit.
The gate refuses an app whose overlay or release file names an environment the unit does not make.

There the cluster refuses what the gate refuses, as dev0 runs unjudged branches: see the unit's
`admission.yaml`. A pod names its environment's priority class or none. A cluster-wide kind, another
namespace and a claim are refused only as `delivery`, which Argo CD makes an app's objects as.

## What judges it

`tests/cluster-units.test.ts` renders every unit in each environment and refuses one that breaks
these rules, naming the object and the fault. To see one refusal, look for its fixture in
`infra/cluster/fixtures/refused`. A new rule comes with a fixture that only it refuses.

The check fetches the kustomize locked in `infra/cluster/versions.json` once, into puni's cache, and
renders without the network, so a unit takes nothing from outside this repository.

## Release files

A release file says which commit's manifests run, its version and the digest of its image. It is JSON,
named after its app or unit, in a directory `releases` beside the units: under `prod` for an app, under
`platform` for a unit of the platform, which has no digest. `tests/cluster-releases.test.ts` refuses a
commit that is not on main and a version that is not its commit's. The form is
[`readReleaseFile`](../../libs/puni/shared/releases/src/release-file.ts#readReleaseFile), the version
[`versionOf`](../../libs/puni/shared/releases/src/version.ts#versionOf).
