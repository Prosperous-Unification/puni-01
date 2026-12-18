import type { PuniFileSystem } from '@puni-monorepo/shared-ports';

export interface PuniLocalPortsRequirements {
  readonly fileSystem: Pick<PuniFileSystem, 'exists' | 'readText'>;
}

/** `unknown` where this host has none of the kernel's socket tables, as off Linux. */
export type PuniPortUse = 'in use' | 'free' | 'unknown';

export type PuniFreePort = { readonly port: number } | { readonly problem: string };

export interface PuniLocalPortsResource {
  /** The first port no socket of this host holds; ssh's own bind settles a race it then loses. */
  freePort(): PuniFreePort;
  portUse(port: number): PuniPortUse;
}

/** The kernel's IPv4 and IPv6 TCP socket tables, read rather than bound: a resource binds nothing. */
const socketTables = ['/proc/net/tcp', '/proc/net/tcp6'];

/**
 * Where a forward's local port is looked for: below Linux's default ephemeral range (32768-60999),
 * so an outgoing connection is not given the port between choosing it and ssh binding it.
 */
const forwardPorts: { readonly first: number; readonly last: number } = {
  first: 20000,
  last: 32767,
};

/** Every local port a row of the tables holds, in any state: each one would refuse a bind. */
function heldPortsOf(tables: readonly string[]): ReadonlySet<number> {
  return new Set(
    tables.flatMap((table) =>
      table
        .split('\n')
        .slice(1)
        .flatMap((line) => {
          const hexPort = line.trim().split(/\s+/u)[1]?.split(':').at(-1);
          return hexPort === undefined || hexPort === '' ? [] : [parseInt(hexPort, 16)];
        }),
    ),
  );
}

export function createLocalPorts({
  fileSystem,
}: PuniLocalPortsRequirements): PuniLocalPortsResource {
  const heldPorts = (): ReadonlySet<number> | undefined => {
    const tables = socketTables.filter((path) => fileSystem.exists(path));
    if (tables.length === 0) return undefined;
    return heldPortsOf(tables.map((path) => fileSystem.readText(path)));
  };
  return {
    freePort() {
      const held = heldPorts();
      if (held === undefined) {
        return {
          problem: `this host has neither ${socketTables.join(' nor ')} to read port use from`,
        };
      }
      for (let port = forwardPorts.first; port <= forwardPorts.last; port += 1) {
        if (!held.has(port)) return { port };
      }
      return {
        problem: `every local port from ${String(forwardPorts.first)} to ${String(forwardPorts.last)} is in use`,
      };
    },
    portUse(port) {
      const held = heldPorts();
      if (held === undefined) return 'unknown';
      return held.has(port) ? 'in use' : 'free';
    },
  };
}
