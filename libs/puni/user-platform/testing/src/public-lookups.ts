import { mock } from 'bun:test';
import dns from 'node:dns';
import { isIP } from 'node:net';
import { isLocalHost, isLoopbackAddress, isReservedName } from './local-hosts';

type Lookup = (this: unknown, ...given: readonly unknown[]) => unknown;

const lookupNames = [
  'lookup',
  'resolve',
  'resolve4',
  'resolve6',
  'resolveAny',
  'resolveCaa',
  'resolveCname',
  'resolveMx',
  'resolveNaptr',
  'resolveNs',
  'resolvePtr',
  'resolveSoa',
  'resolveSrv',
  'resolveTxt',
];

/** A named import of a builtin module keeps the function it found, so the module is given anew. */
function renewImports(): void {
  void mock.module('node:dns', () => ({ ...dns, default: dns }));
  void mock.module('node:dns/promises', () => ({ ...dns.promises, default: dns.promises }));
}

/** A resolver that a test pointed at a name server of its own on this machine. */
function asksTestServer(owner: unknown): boolean {
  if (!(owner instanceof dns.Resolver || owner instanceof dns.promises.Resolver)) return false;
  const servers = owner.getServers();
  const addresses = servers.map((server) => server.replace(/^\[|\]?:\d+$/gu, ''));
  return servers.join() !== dns.getServers().join() && addresses.every(isLoopbackAddress);
}

/** Why `name` is not looked up, or `undefined` where its lookup leaves this machine alone. */
function refusalOf(name: unknown, refuse: (target: string) => Error): Error | undefined {
  if (typeof name !== 'string' || isIP(name) !== 0 || isLocalHost(name)) return undefined;
  if (!isReservedName(name)) return refuse(`the DNS lookup of ${name}`);
  return Object.assign(new Error(`query ENOTFOUND ${name}`), { code: 'ENOTFOUND' });
}

/**
 * Has `refuse` make the failure of every DNS lookup of a public name by Bun's `node:dns`, until what
 * it returns is called. A reserved name is missing without one, as the public resolvers would say.
 */
export function refusePublicLookups(refuse: (target: string) => Error): () => void {
  const restores: (() => void)[] = [];
  const replaceLookups = (
    owner: object,
    fail: (failure: Error, given: readonly unknown[]) => unknown,
  ) => {
    for (const name of lookupNames) {
      const original: unknown = Reflect.get(owner, name);
      if (typeof original !== 'function') continue;
      const replacement: Lookup = function (...given) {
        const failure = asksTestServer(this) ? undefined : refusalOf(given[0], refuse);
        return failure === undefined ? Reflect.apply(original, this, given) : fail(failure, given);
      };
      Reflect.set(owner, name, replacement);
      restores.push(() => {
        Reflect.set(owner, name, original);
      });
    }
  };
  const reject = (failure: Error) => Promise.reject(failure);
  const callBack = (failure: Error, given: readonly unknown[]) => {
    const callback = given.at(-1);
    if (typeof callback !== 'function') throw failure;
    queueMicrotask(() => {
      Reflect.apply(callback, undefined, [failure]);
    });
  };
  replaceLookups(dns.promises, reject);
  replaceLookups(dns.promises.Resolver.prototype, reject);
  replaceLookups(dns, callBack);
  replaceLookups(dns.Resolver.prototype, callBack);
  renewImports();
  return () => {
    for (const restore of restores.splice(0)) restore();
    renewImports();
  };
}
