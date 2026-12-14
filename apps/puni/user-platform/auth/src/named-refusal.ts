import { APIError } from 'better-auth';
import type { PuniNamedErrorBody } from '@puni-monorepo/user-platform-contracts';

/** In the names better-auth reads, so that a callback puts them in the address it redirects to. */
export function refusalOf({ error: code, error_description: message }: PuniNamedErrorBody) {
  return new APIError('FORBIDDEN', { code, message });
}
