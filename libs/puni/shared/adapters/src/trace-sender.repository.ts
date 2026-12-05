import { describeCause } from '@puni-monorepo/shared-failures';
import type { TraceSender } from '@puni-monorepo/shared-ports';
import { TraceUnsent } from './failures';

/** How long a send waits for the collector before it gives up. */
const sendTimeoutMs = 5000;

/**
 * The {@link TraceSender} of this machine: an HTTP POST of the JSON body, which gives up after
 * {@link sendTimeoutMs}.
 */
export function createTraceSender(): TraceSender {
  return {
    async send(endpoint, body) {
      const address = `${endpoint}/v1/traces`;
      let response: Response;
      try {
        response = await fetch(address, {
          method: 'POST',
          redirect: 'manual',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(sendTimeoutMs),
        });
      } catch (cause) {
        throw new TraceUnsent({ details: { address, reason: describeCause(cause) }, cause });
      }
      await response.body?.cancel();
      if (!response.ok) {
        throw new TraceUnsent({
          details: { address, reason: `it answered ${String(response.status)}` },
        });
      }
    },
  };
}
