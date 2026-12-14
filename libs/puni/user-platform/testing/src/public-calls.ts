import { PuniPublicCallRefused, PuniPublicCallsMade } from './failures';
import { addFetchLayer } from './fetch-layers';
import { isLocalHost, isReservedName } from './local-hosts';
import { refusePublicLookups } from './public-lookups';

/**
 * Refuses each `fetch` and DNS lookup of this process that would leave the machine, until `restore`:
 * of Google, GitHub, Microsoft, a public resolver or any other host that no stub answers. The code
 * under test may handle the refusal, so `assertNone` fails by name for what was refused since it was
 * last called. A socket opened to an address is not seen. A program a test starts as a process of
 * its own calls this in its `.test-host.ts`.
 */
export function refusePublicCalls() {
  const refused: string[] = [];
  const refuse = (target: string): Error => {
    refused.push(target);
    return new PuniPublicCallRefused({ details: { target } });
  };
  const removeLayer = addFetchLayer('refusing', ({ url, sender }) => {
    const { hostname, host } = url;
    const isHttp = url.protocol === 'http:' || url.protocol === 'https:';
    if (!isHttp || isLocalHost(hostname)) return undefined;
    // The safe fetch maps a reserved name to a test host or asks its own resolver.
    if (sender === 'replacement' && isReservedName(hostname)) return undefined;
    throw refuse(`the request to ${host}`);
  });
  const restoreLookups = refusePublicLookups(refuse);
  return {
    assertNone: (cause?: unknown): void => {
      const calls = refused.splice(0);
      if (calls.length > 0) throw new PuniPublicCallsMade({ details: { calls }, cause });
    },
    restore: (): void => {
      restoreLookups();
      removeLayer();
    },
  };
}

/** Runs `work` under the guard of `refusePublicCalls`, and rejects where it refused anything. */
export async function runWithoutPublicCalls<Value>(work: () => Promise<Value>): Promise<Value> {
  const guard = refusePublicCalls();
  try {
    const value = await work();
    guard.assertNone();
    return value;
  } catch (cause) {
    guard.assertNone(cause);
    throw cause;
  } finally {
    guard.restore();
  }
}
