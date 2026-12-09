import { describeCause, scrubbedFields } from '@puni-monorepo/shared-failures';
import type { PuniTraceSender } from '@puni-monorepo/shared-ports';
import { PuniTraceUnsent } from './failures';

const sendTimeoutMs = 5000;

/** Where OTLP JSON holds text: each attribute's `value`, and a span status's `message`. */
const otlpTextFields = ['value', 'message'];

export function createTraceSender(): PuniTraceSender {
  return {
    async send(endpoint, body) {
      const address = `${endpoint}/v1/traces`;
      let response: Response;
      try {
        response = await fetch(address, {
          method: 'POST',
          redirect: 'manual',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(scrubbedFields(body, otlpTextFields)),
          signal: AbortSignal.timeout(sendTimeoutMs),
        });
      } catch (cause) {
        throw new PuniTraceUnsent({ details: { address, reason: describeCause(cause) }, cause });
      }
      await response.body?.cancel();
      if (!response.ok) {
        throw new PuniTraceUnsent({
          details: { address, reason: `it answered ${String(response.status)}` },
        });
      }
    },
  };
}
