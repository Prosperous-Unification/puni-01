import { PuniPublicCallRefused, PuniPublicCallsMade } from './failures';
import { addFetchLayer } from './fetch-layers';
import { isLocalHost, isLoopbackAddress, isReservedName } from './local-hosts';
import { refusePublicLookups } from './public-lookups';

/** How each guard in force refuses a target and records it. */
const guards = new Set<(target: string) => Error>();

/**
 * Refuses each `fetch` and DNS lookup off the machine until `restore`: Google, GitHub, Microsoft,
 * public resolvers, any unstubbed host. Code may handle refusals, so `assertNone` fails by name for
 * those since last call. Raw sockets go unseen. Child processes call it in `.test-host.ts`.
 */
export function refusePublicCalls() {
  const refused: string[] = [];
  const refuse = (target: string): Error => {
    refused.push(target);
    return new PuniPublicCallRefused({ details: { target } });
  };
  guards.add(refuse);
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
      guards.delete(refuse);
      restoreLookups();
      removeLayer();
    },
  };
}

/** Unlike `isLocalHost`, not a service the environment names elsewhere. */
function isThisMachine({ hostname }: URL): boolean {
  return hostname === 'localhost' || isLoopbackAddress(hostname.replace(/^\[|\]$/gu, ''));
}

/**
 * Transport for a test's safe fetch (`Bun.fetch` defies guards): refuses off-machine addresses,
 * counted by the `refusePublicCalls` guard in force.
 */
export async function sendWithinMachine(url: URL, init: BunFetchRequestInit): Promise<Response> {
  if (isThisMachine(url)) return Bun.fetch(url, { ...init, redirect: 'manual' });
  // The safe fetch puts the address in the URL, and the host it stands for in this header.
  const target = `the request to ${new Headers(init.headers).get('host') ?? url.host}`;
  const [failure] = [...guards].map((refuse) => refuse(target));
  throw failure ?? new PuniPublicCallRefused({ details: { target } });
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
