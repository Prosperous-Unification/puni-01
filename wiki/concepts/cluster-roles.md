---
puni-doc-type: wiki-page
title: Cluster roles
read-when: choosing which server runs Argo CD, CI or an environment, or meeting a refusal of a placement label
---

# Cluster roles

Argo CD, CI and each environment are roles: `delivery`, `ci`, `prod`, `stag` and `dev0`, the placement
labels `infra/cluster/placement.json` lists with the share of a server each may take. Which server
holds which label is said in one place, the server's line in the node inventory of the records
repository, beside its other roles. The cluster follows it at the next converge of the k3s
server. The API server and its datastore are no such role: they stay on the server that holds
`k3s-server`.

```json
{
  "name": "m1plat1",
  "type": "plat",
  "roles": ["k3s-server", "delivery", "ci", "prod", "stag", "dev0"],
  "memoryGiB": 31
}
```

## What converge refuses

Before anything connects, converge refuses an inventory that names a role that is none, gives a label
to two servers or to a server outside the cluster, which is the holder of `k3s-server`,
or gives a server labels whose shares need more memory than its `memoryGiB`. A server with a placement
label names its memory in GiB for that check. A label that no server holds is allowed: its role is not
running, and the play says so.

## What the k3s server does with it

Converge hands every play the labels of each server of the cluster as `puni_placement`, which no vars
file may set. The role `k3s_server` then gives each server the label `puni.dev/capability-LABEL` for
each word of its line, takes off every other label with that prefix, and leaves every other label as
it is. A preview shows the labels it would change.

A label alone moves nothing that runs, so when a label goes off a server the role deletes that server's
pods that select it: their controllers make them again where the label is now, or they wait until some
server has it again. It refuses to take a label off a server that holds a claim of it, a volume claim
in a namespace whose `puni.dev/placement` is that label, as the data would stay behind.

Traefik listens on loopback behind Caddy, so it must run where Caddy does: it selects the label
`ingress`, which the role gives to the server it runs on and to no other. `ingress` is no word of the
inventory.

A test VM of type `plat` takes its labels from `k3s_server_test_labels` in its test vars, which a real
node refuses. The cases `plat.k3s.placement` and `plat.k3s.traefik-beside-caddy` and the scenario
`infra/ansible/tests/plat/placement.ts` prove all of this on a test VM.
