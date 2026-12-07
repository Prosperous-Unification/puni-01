import type { PuniProjectSource } from '@puni-monorepo/shared-checkout';

/** What the Nx module exports: the map's project source for an Nx workspace. */
export interface PuniNxExports {
  readonly nxProjectSource: PuniProjectSource;
}
