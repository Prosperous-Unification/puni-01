import { describeCause } from '@puni-monorepo/shared-failures';
import { PuniFileUnreadable } from './failures';

export function readOrRefuse(path: string, read: () => string): string {
  try {
    return read();
  } catch (cause) {
    throw new PuniFileUnreadable({ details: { path, reason: describeCause(cause) }, cause });
  }
}
