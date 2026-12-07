import { describeCause } from '@puni-monorepo/shared-failures';
import { PuniFileUnreadable } from './failures';

/**
 * The text `read` gives for the file at `path`.
 *
 * @throws PuniFileUnreadable naming `path`, with the runtime's error as its cause, when `read` throws.
 */
export function readOrRefuse(path: string, read: () => string): string {
  try {
    return read();
  } catch (cause) {
    throw new PuniFileUnreadable({ details: { path, reason: describeCause(cause) }, cause });
  }
}
