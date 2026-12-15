import { join } from 'node:path';

export const nodeInventoryPath = 'dash/ops/nodes.json';

export const k3sServerRole = 'k3s-server';

/**
 * The roles a server may hold beside the placement labels, which `infra/cluster/placement.json`
 * lists (clusterPlacementOf).
 */
export const serverRoles = [k3sServerRole, 'bastion'] as const;

export const nodeNamePattern = /^[a-z0-9][a-z0-9-]*$/u;

/** Never starts with `-`, an ssh option; no `#` or `@`, which Ansible and `ssh -G` read apart. */
export const sshDestinationPattern = /^[A-Za-z0-9._][A-Za-z0-9._-]*$/u;

export const rolePattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

/** Nothing inside single quotes is special; each quote inside becomes `'\''`. */
export function quoteForPosixShell(text: string): string {
  return `'${text.replaceAll("'", "'\\''")}'`;
}

/** A name repeats its type: `m1plat1` is a `plat`. A type chooses a playbook, never a role. */
export const nodeTypes = ['bast', 'plat', 'agent', 'agentproxy'] as const;

export type PuniNodeType = (typeof nodeTypes)[number];

export function typeInName(name: string): string | undefined {
  return /^[a-z][0-9]+([a-z]+)[0-9]+$/u.exec(name)?.[1];
}

export const testInventoryFile = 'nodes.json';

export function testInventoryText(names: readonly string[]): string {
  const nodes = names.map((name) => ({
    name,
    ssh: name,
    roles: [],
    ...(typeInName(name) === undefined ? {} : { type: typeInName(name) }),
    test: true,
  }));
  return `${JSON.stringify({ nodes }, null, 2)}\n`;
}

export function puniCacheDirectory(
  variables: Readonly<Record<string, string>>,
  home: string,
): string {
  const xdg = variables['XDG_CACHE_HOME'];
  return join(xdg !== undefined && xdg !== '' ? xdg : join(home, '.cache'), 'puni');
}

/**
 * The test VM `puni dash ops vm test` makes for a type, and its SSH port on 127.0.0.1: one per type,
 * so the types can be tested side by side, apart from the VMs a person starts by hand.
 */
export function testVmNameOf(type: PuniNodeType): string {
  return `t9${type}1`;
}

export function testVmPortOf(type: PuniNodeType): number {
  return 22_900 + nodeTypes.indexOf(type);
}
