import type { PuniFileSystem, PuniProcessRunner } from '@puni-monorepo/shared-ports';
import type { PuniDashboardReachResource } from '../contract';
import { buildSshArguments } from '../remote-shell.resource';
import { isPortListened } from './dashboards';

export interface PuniDashboardReachRequirements {
  readonly processRunner: PuniProcessRunner;
  readonly fileSystem: PuniFileSystem;
}

/** The kernel's TCP tables, which say what listens on this machine; Linux has them. */
const tcpTables = ['/proc/net/tcp', '/proc/net/tcp6'];

/** Reaches a node over its SSH alias, as `puni dash ops node ssh` does, its jump host included. */
export function createDashboardReach({
  processRunner,
  fileSystem,
}: PuniDashboardReachRequirements): PuniDashboardReachResource {
  return {
    answerOf: (destination, command, cwd) =>
      processRunner.run(buildSshArguments(destination, command), { cwd }),
    holdForward: (argv, cwd) => processRunner.runAttached(argv, { cwd }),
    portUse(port) {
      const tables = tcpTables.filter((path) => fileSystem.exists(path));
      if (tables.length === 0) return 'unknown';
      return isPortListened(
        tables.map((path) => fileSystem.readText(path)),
        port,
      )
        ? 'in use'
        : 'free';
    },
  };
}
