/** The node inventory, relative to the records repository root. */
export const nodeInventoryPath = 'dash/ops/nodes.json';

/** The role of the node that runs the k3s server, where `ops k3s` runs kubectl. */
export const k3sServerRole = 'k3s-server';

/** A node name: lower-case letters, digits and hyphens, starting with a letter or digit. */
export const nodeNamePattern = /^[a-z0-9][a-z0-9-]*$/u;

/**
 * An SSH destination: one token from the operator's own SSH configuration, no whitespace, not
 * starting with `-`, so `ssh` can never read it as an option.
 */
export const sshDestinationPattern = /^[^\s-]\S*$/u;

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
export type NodeType = (typeof nodeTypes)[number];

/** The type part of a node name: `plat` of `m1plat1`, or `undefined` for a name of another form. */
export function typeInName(name: string): string | undefined {
  return /^[a-z][0-9]+([a-z]+)[0-9]+$/u.exec(name)?.[1];
}
