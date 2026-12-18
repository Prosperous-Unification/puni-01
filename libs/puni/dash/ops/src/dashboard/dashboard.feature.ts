import { join } from 'node:path';
import {
  type PuniCheckoutFilesResource,
  explainDefect,
  type PuniRepositoryRegistryResource,
} from '@puni-monorepo/shared-checkout';
import {
  type PuniCallStop,
  type PuniServiceTable,
  serviceOf,
  unlessStopped,
} from '@puni-monorepo/shared-service';
import type {
  PuniNodeInventoryResource,
  PuniOpsCommandSignatures,
  PuniOpsNode,
  PuniTestVmsResource,
} from '../contract';
import type {
  PuniDashboardReachResource,
  PuniDashboards,
  PuniOpsDashboardInput,
  PuniOpsDashboardOutcome,
} from './dashboard-contract';
import { PuniDashboardSettingsUnread, PuniNodeUnknown, opsDefects } from '../failures';
import { k3sServerRole } from '../nodes';
import {
  argoCdPlaceOf,
  argoCdSettingsPath,
  argoWorkflowsPlace,
  clusterAddressCommand,
  clusterAddressOf,
  forwardArguments,
  localAddressOf,
  loginScript,
  type PuniDashboardPlace,
} from './dashboards';

/** Argo CD's place is read from the argocd role in this checkout, so both name the same viewer. */
function placeOf(
  { dashboard }: PuniOpsDashboardInput,
  readSettings: () => string | undefined,
): PuniDashboardPlace {
  if (dashboard === 'workflows') return argoWorkflowsPlace;
  const text = readSettings();
  if (text === undefined) {
    throw new PuniDashboardSettingsUnread({
      details: { path: argoCdSettingsPath, problem: 'is missing' },
    });
  }
  const read = argoCdPlaceOf(text);
  if ('problem' in read) {
    throw new PuniDashboardSettingsUnread({
      details: { path: argoCdSettingsPath, problem: read.problem },
    });
  }
  return read.place;
}

export function createDashboards({
  checkoutRegistry,
  checkoutFiles,
  nodeInventory,
  testVms,
  dashboardReach,
}: {
  readonly checkoutRegistry: PuniRepositoryRegistryResource;
  readonly checkoutFiles: PuniCheckoutFilesResource;
  readonly nodeInventory: PuniNodeInventoryResource;
  readonly testVms: PuniTestVmsResource;
  readonly dashboardReach: PuniDashboardReachResource;
}): PuniDashboards {
  const serverOf = (cwd: string, testVm: string | undefined): PuniOpsNode => {
    if (testVm !== undefined) return nodeInventory.findTestVm(testVms.directory(), testVm);
    const records = checkoutRegistry.resolve(checkoutRegistry.locate(cwd), 'system-records');
    return nodeInventory.findByRole(checkoutFiles.open(records.root, records.type), k3sServerRole);
  };
  const settingsOf = (cwd: string) => (): string | undefined => {
    const repository = checkoutRegistry.locate(cwd);
    const files = checkoutFiles.open(repository.root, repository.type);
    return files.describe(argoCdSettingsPath) === 'file'
      ? files.readText(argoCdSettingsPath)
      : undefined;
  };
  return {
    openDashboard(cwd, input): PuniOpsDashboardOutcome | PuniCallStop {
      let node: PuniOpsNode;
      let place: PuniDashboardPlace;
      try {
        node = serverOf(cwd, input.testVm);
        place = placeOf(input, settingsOf(cwd));
      } catch (caught) {
        if (caught instanceof PuniNodeUnknown) return { kind: 'refused', reason: caught.message };
        if (caught instanceof PuniDashboardSettingsUnread) {
          return { kind: 'defective', reason: caught.message, cause: caught };
        }
        const reason = explainDefect(caught, opsDefects);
        if (reason === undefined) throw caught;
        return { kind: 'defective', reason, cause: caught };
      }
      const port = input.port ?? place.localPort;
      if (dashboardReach.portUse(port) === 'in use') {
        return {
          kind: 'refused',
          reason: `port ${String(port)} on this machine is in use, so the forward cannot listen there; give another with --port`,
        };
      }
      // A test VM's name resolves only in the test VMs' own ssh_config, as converge reads it.
      const destination =
        input.testVm === undefined
          ? [node.ssh]
          : ['-F', join(testVms.directory(), 'ssh_config'), node.ssh];
      const answer = dashboardReach.answerOf(destination, clusterAddressCommand(place), cwd);
      if (answer.kind === 'unstarted') {
        return { kind: 'defective', reason: `ssh could not start: ${answer.reason}` };
      }
      const cluster = clusterAddressOf(answer, place, node.name);
      if (cluster.kind === 'not installed') return { kind: 'refused', reason: cluster.reason };
      if (cluster.kind === 'unread') return { kind: 'defective', reason: cluster.reason };
      const ran = dashboardReach.holdForward(
        forwardArguments(
          destination,
          { localPort: port, address: cluster.address, servicePort: place.servicePort },
          loginScript(place, port),
        ),
        cwd,
      );
      if (ran.kind === 'unstarted') {
        return { kind: 'defective', reason: `ssh could not start: ${ran.reason}` };
      }
      return {
        kind: 'forwarded',
        dashboard: input.dashboard,
        node: node.name,
        address: localAddressOf(port),
        exitCode: ran.exitCode,
      };
    },
  };
}

export function createDashOpsServices({
  opsServices,
  dashboards,
}: {
  readonly opsServices: PuniServiceTable<Omit<PuniOpsCommandSignatures, 'dash ops dashboard'>>;
  readonly dashboards: PuniDashboards;
}): PuniServiceTable<PuniOpsCommandSignatures> {
  return {
    ...opsServices,
    'dash ops dashboard': serviceOf('dash ops dashboard', (root, input) =>
      unlessStopped(dashboards.openDashboard(root, input)),
    ),
  };
}
