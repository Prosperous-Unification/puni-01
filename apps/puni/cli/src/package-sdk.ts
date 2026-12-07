/**
 * The `puni.*` SDK as `@puni-01/puni/sdk`: open it over a graph of its own, call any leaf at its
 * command path with `{ input, env }`, and close it once done.
 */
export { openPuniSdk } from './composition';
export type {
  PuniServiceCallEnv,
  PuniServiceCallMeta,
  PuniSecretRef,
  PuniServiceCall,
  PuniServiceCallResult,
} from '@puni-monorepo/shared-service';
export type { PuniSdk, PuniSdkCall } from './sdk';
