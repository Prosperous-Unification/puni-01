import { explainDefect } from '@puni-monorepo/shared-checkout';
import { defectCall, refuseCall } from '@puni-monorepo/shared-service';
import {
  PuniLeaseServerDown,
  PuniServiceTargetNameRefused,
  PuniServiceTargetsRefused,
  PuniServiceTargetUnknown,
} from '@puni-monorepo/shared-test-services';
import { describeCause } from '@puni-monorepo/shared-failures';
import type { PuniTestServicesCommands } from './contract';
import type { PuniTestServicesResource } from './test-services';
import {
  PuniHostMemoryLockHeld,
  PuniServiceDrifted,
  PuniServiceHealthMissing,
  PuniServiceLeasesLive,
  PuniServicePostgresStopped,
  PuniServicesMemoryShort,
  PuniServiceTargetLockHeld,
  PuniServiceTargetRemote,
  opsDefects,
} from './failures';

/**
 * Refused: what the person can change (the target asked for, drift from the pin, a container with
 * no health check, free memory, live leases, a stopped Postgres, a lock another command holds).
 * Any other failure is a defect of the host.
 */
async function servicing<Output>(work: () => Promise<Output>): Promise<Output> {
  try {
    return await work();
  } catch (caught) {
    if (
      caught instanceof PuniServiceTargetRemote ||
      caught instanceof PuniServiceTargetUnknown ||
      caught instanceof PuniServiceTargetNameRefused ||
      caught instanceof PuniServiceTargetsRefused ||
      caught instanceof PuniServiceDrifted ||
      caught instanceof PuniServiceHealthMissing ||
      caught instanceof PuniServicesMemoryShort ||
      caught instanceof PuniServiceLeasesLive ||
      caught instanceof PuniServicePostgresStopped ||
      caught instanceof PuniServiceTargetLockHeld ||
      caught instanceof PuniHostMemoryLockHeld ||
      caught instanceof PuniLeaseServerDown
    ) {
      return refuseCall(caught.message, caught);
    }
    return defectCall(explainDefect(caught, opsDefects) ?? describeCause(caught), caught);
  }
}

/** `puni dash ops services up` and `down`, through the services resource `testServices`. */
export function createTestServicesCommands({
  testServices,
}: {
  readonly testServices: PuniTestServicesResource;
}): PuniTestServicesCommands {
  return {
    'dash ops services up': {
      name: 'dash ops services up',
      run: async ({ input, env }) => ({
        output: await servicing(() => testServices.up(env.workspace.root, input)),
      }),
    },
    'dash ops services down': {
      name: 'dash ops services down',
      run: async ({ input }) => ({
        output: await servicing(() => testServices.down(input)),
      }),
    },
  };
}
