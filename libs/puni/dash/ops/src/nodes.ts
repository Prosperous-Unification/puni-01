import { join } from 'node:path';

/** The node inventory, relative to the records repository root. */
export const nodeInventoryPath = 'dash/ops/nodes.json';

/** The role of the node that runs the k3s server, where `ops k3s` runs kubectl. */
export const k3sServerRole = 'k3s-server';

/** A node name: lower-case letters, digits and hyphens, starting with a letter or digit. */
export const nodeNamePattern = /^[a-z0-9][a-z0-9-]*$/u;

/**
 * An SSH destination: an alias from the operator's own SSH configuration, made only of letters,
 * digits, dots, underscores and hyphens, and not starting with `-`. So `ssh` never reads it as
 * an option, and Ansible's inventory reads it exactly as `ssh -G` does: a `#` or an `@` could
 * make the two see different hosts.
 */
export const sshDestinationPattern = /^[A-Za-z0-9._][A-Za-z0-9._-]*$/u;

/** A role: words of lower-case letters and digits joined by single hyphens, such as `k3s-server`. */
export const rolePattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

/**
 * `text` quoted for a POSIX shell as one word: wrapped in single quotes, each single quote inside
 * closed, escaped and reopened (`'\''`). Nothing inside single quotes is special, so spaces,
 * `$`, `;`, backslashes and newlines reach the program unchanged.
 */
export function quoteForPosixShell(text: string): string {
  return `'${text.replaceAll("'", "'\\''")}'`;
}

/**
 * The closed list of node types: `bast` the bastion, `plat` the platform server, `agent` the
 * owner's agent host and `agentproxy` the proxy server for agents' traffic. A node's name repeats
 * its type as the letters between its leading letter and number and its trailing number, so
 * `m1plat1` is a `plat`; a type is how a playbook is chosen, never a role.
 */
export const nodeTypes = ['bast', 'plat', 'agent', 'agentproxy'] as const;

/** One of the {@link nodeTypes}. */
export type PuniNodeType = (typeof nodeTypes)[number];

/** The type part of a node name: `plat` of `m1plat1`, or `undefined` for a name of another form. */
export function typeInName(name: string): string | undefined {
  return /^[a-z][0-9]+([a-z]+)[0-9]+$/u.exec(name)?.[1];
}

/** The test VMs' inventory, in their directory: every VM that is up, as `ops vm up` writes it. */
export const testInventoryFile = 'nodes.json';

/**
 * The text of the test VMs' inventory for the VMs named `names`: each a test machine whose SSH
 * alias is its name and whose type is the one its name says, with no roles.
 */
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

/**
 * puni's cache directory on this machine: `puni` under `XDG_CACHE_HOME`, else under `.cache` in
 * the home directory `home`. The test VMs live in its `test-vms`, and converge runs keep their
 * state in its `converge-runs`.
 */
export function puniCacheDirectory(
  variables: Readonly<Record<string, string>>,
  home: string,
): string {
  const xdg = variables['XDG_CACHE_HOME'];
  return join(xdg !== undefined && xdg !== '' ? xdg : join(home, '.cache'), 'puni');
}
