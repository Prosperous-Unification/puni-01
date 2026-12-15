import { describeValue, isRecord, parseJson } from '@puni-monorepo/shared-checkout';
import type { PuniOpsNode } from './contract';
import { k3sServerRole, serverRoles } from './nodes';

/** Where puni-01 lists the placement labels, with the share of the server each may take. */
export const placementFilePath = 'infra/cluster/placement.json';

/**
 * The extra var converge hands every play: a vars file may not set a `puni_` name (readVars), so
 * the labels the k3s server sets come from the inventory alone.
 */
export const placementVar = 'puni_placement';

/** What `infra/cluster/placement.json` says that the inventory is checked against. */
export interface PuniPlacementFile {
  readonly prefix: string;
  readonly value: string;
  readonly namespaceLabel: string;
  readonly shares: Readonly<Record<string, { readonly memoryGiB: number }>>;
}

/**
 * What the k3s server's play is handed as {@link placementVar}: how a label is spelt in the
 * cluster, every placement label, and every server of the cluster by name with the labels its
 * inventory entry gives it, none for a server that holds none. A label no server holds is allowed:
 * its role is not running, which the play shows.
 */
export interface PuniClusterPlacement {
  readonly prefix: string;
  readonly value: string;
  readonly namespaceLabel: string;
  readonly labels: readonly string[];
  readonly nodes: Readonly<Record<string, readonly string[]>>;
}

type Refuse = (problem: string) => never;

function text(record: Readonly<Record<string, unknown>>, key: string, refuse: Refuse): string {
  const value = record[key];
  if (typeof value !== 'string' || value === '') {
    return refuse(`gives ${key} as ${describeValue(value)}; expected text`);
  }
  return value;
}

/** Reads the parts of the placement file the inventory is checked against; the rest is the gate's. */
export function readPlacementFile(source: string, refuse: Refuse): PuniPlacementFile {
  const read = parseJson(source);
  if ('problem' in read) return refuse(read.problem);
  const parsed = read.value;
  if (!isRecord(parsed)) return refuse('is not a JSON object');
  const label = parsed['nodeLabel'];
  if (!isRecord(label)) {
    return refuse(`gives nodeLabel as ${describeValue(label)}; expected {"prefix", "value"}`);
  }
  const shares = parsed['shares'];
  if (!isRecord(shares) || Object.keys(shares).length === 0) {
    return refuse(`gives shares as ${describeValue(shares)}; expected a share for each label`);
  }
  return {
    prefix: text(label, 'prefix', refuse),
    value: text(label, 'value', refuse),
    namespaceLabel: text(parsed, 'namespaceLabel', refuse),
    shares: Object.fromEntries(
      Object.entries(shares).map(([name, share]) => {
        const memory = isRecord(share) ? share['memoryGiB'] : undefined;
        if (typeof memory !== 'number' || !(memory > 0)) {
          return refuse(`gives the share of ${name} no memoryGiB above 0`);
        }
        return [name, { memoryGiB: memory }];
      }),
    ),
  };
}

const listed = (words: readonly string[]) => words.join(', ');

/**
 * Says which server of the cluster holds which placement label, refusing an inventory that names
 * a word no server may hold, gives a label to two servers or to one outside the cluster, or gives
 * a server labels whose shares add up to more memory than its `memoryGiB`. The cluster is the
 * server that holds k3s-server. Runs before anything connects.
 */
export function clusterPlacementOf(
  nodes: readonly PuniOpsNode[],
  placement: PuniPlacementFile,
  refuse: Refuse,
): PuniClusterPlacement {
  const labels = Object.keys(placement.shares);
  const known = [...serverRoles, ...labels];
  for (const node of nodes) {
    const unknown = node.roles.find((role) => !known.includes(role));
    if (unknown !== undefined) {
      refuse(
        `gives ${node.name} the role ${unknown}, which is none; a server may hold ${listed(known)}`,
      );
    }
  }
  const servers = nodes.filter((node) => node.roles.includes(k3sServerRole));
  if (servers.length > 1) {
    refuse(
      `gives ${k3sServerRole} to ${listed(servers.map((node) => node.name))}; the cluster has one k3s server`,
    );
  }
  const placed = (node: PuniOpsNode) => node.roles.filter((role) => labels.includes(role));
  for (const label of labels) {
    const holders = nodes.filter((node) => node.roles.includes(label));
    if (holders.length > 1) {
      refuse(
        `gives the placement label ${label} to ${listed(holders.map((node) => node.name))}; a label goes on one server, or on none`,
      );
    }
  }
  for (const node of nodes) {
    const own = placed(node);
    if (own.length === 0) continue;
    if (!servers.includes(node)) {
      refuse(
        `gives ${node.name} the placement labels ${listed(own)}, but it is no server of the cluster: only the holder of ${k3sServerRole} is`,
      );
    }
    if (node.memoryGiB === undefined) {
      refuse(
        `gives ${node.name} the placement labels ${listed(own)} and no memoryGiB; a server with a placement label names its memory in GiB, which their shares may not exceed`,
      );
    }
    const taken = own.reduce((sum, label) => sum + (placement.shares[label]?.memoryGiB ?? 0), 0);
    if (taken > node.memoryGiB) {
      refuse(
        `gives ${node.name} the placement labels ${listed(own)}, whose shares take ${String(taken)} GiB of memory, more than its ${String(node.memoryGiB)} GiB`,
      );
    }
  }
  return {
    prefix: placement.prefix,
    value: placement.value,
    namespaceLabel: placement.namespaceLabel,
    labels,
    nodes: Object.fromEntries(servers.map((node) => [node.name, placed(node)])),
  };
}
