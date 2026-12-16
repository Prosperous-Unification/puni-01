import type { PuniHostState } from '@puni-monorepo/shared-ports';
import { hostStateDirectory } from './round-slots.repository';

/** puni's state directory, as hostStateDirectory resolves it from this process's environment. */
export function createHostState(): PuniHostState {
  return { directory: () => hostStateDirectory(process.env) };
}
