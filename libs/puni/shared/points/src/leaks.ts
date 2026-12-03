import { credentialShapes, holdsAddress } from '@puni-monorepo/shared-failures';

/** Every text of `value`, its keys among them. */
function textsOf(value: object): readonly string[] {
  const texts: string[] = [];
  JSON.stringify(value, (key, held: unknown) => {
    texts.push(key);
    if (typeof held === 'string') texts.push(held);
    return held;
  });
  return texts;
}

/**
 * The first path of this host that `value` holds: one under `root`, where a run works, or under the
 * home directory `root` is in. `undefined` when there is none.
 */
export function hostPathIn(value: object, root: string): string | undefined {
  const home = /^(?:\/home\/[^/]+|\/Users\/[^/]+|\/root|[A-Za-z]:\\Users\\[^\\]+)/u.exec(root)?.[0];
  const texts = textsOf(value);
  return [root, home].find((path) => {
    if (path === undefined || path.length < 2) return false;
    const literal = path.replaceAll(/[.*+?^${}()|[\]\\]/gu, '\\$&');
    const whole = new RegExp(`(?<![\\w.-])${literal}(?![\\w-]|\\.\\w)`, 'u');
    return texts.some((text) => whole.test(text));
  });
}

/** Something a record may not hold: what it is, as a code, and what to do about it. */
export interface Leak {
  readonly code: 'host-path' | 'credential' | 'address';
  readonly problem: string;
}

/**
 * The first thing `value` holds that no record may: a path of the host, under any of `roots` as
 * {@link hostPathIn} says, a credential or an IPv4 address. A credential and an address are never
 * quoted.
 */
export function leakIn(value: object, roots: readonly string[]): Leak | undefined {
  for (const root of roots) {
    const path = hostPathIn(value, root);
    if (path !== undefined) {
      const problem = `it names ${path}; name a file by its path in its repository, not on this host`;
      return { code: 'host-path', problem };
    }
  }
  const texts = textsOf(value);
  const credential = credentialShapes.find(({ pattern }) =>
    texts.some((text) => pattern.test(text)),
  );
  if (credential !== undefined) {
    return { code: 'credential', problem: `it holds what looks like ${credential.name}` };
  }
  return texts.some((text) => holdsAddress(text))
    ? { code: 'address', problem: 'it holds an IPv4 address; name a host without its address' }
    : undefined;
}
