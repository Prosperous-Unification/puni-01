import { type PuniServiceCallEnv, envOutsideCall } from '@puni-monorepo/shared-service';
import { DiBag } from 'di-bag';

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

export const testEnvServices = {
  serviceEnv: DiBag.providerWithLifetime({
    provider: envOutsideCall,
    lifetime: 'scoped:one-per-container',
  }),
};
