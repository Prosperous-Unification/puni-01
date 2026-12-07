import { type PuniServiceCallEnv, envOutsideCall } from '@puni-monorepo/shared-service';
import { DiBag } from 'di-bag';

/** The env of a test call rooted at `root`: host and actor `test`, no secrets. */
export function testEnv(
  root: string,
  changes: Partial<PuniServiceCallEnv> = {},
): PuniServiceCallEnv {
  return {
    host: { id: 'test', platform: 'linux', labels: {} },
    workspace: { root },
    actor: { kind: 'person', id: 'test' },
    secrets: {},
    ...changes,
  };
}

/**
 * The `serviceEnv` a test graph registers, as the app's does: scoped one per container, and
 * refused outside a call. Open a call with
 * `container.createChildContainer(['serviceEnv'], { serviceEnv: () => testEnv(root) })`.
 */
export const testEnvServices = {
  serviceEnv: DiBag.providerWithLifetime({
    provider: envOutsideCall,
    lifetime: 'scoped:one-per-container',
  }),
};
