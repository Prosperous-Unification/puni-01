import { credentialShapes, holdsAddress } from '@puni-monorepo/shared-failures';

function textsOf(value: object): readonly string[] {
  const texts: string[] = [];
  JSON.stringify(value, (key, held: unknown) => {
    texts.push(key, key.replaceAll(/\s+/gu, ' '));
    if (typeof held === 'string') texts.push(held, held.replaceAll(/\s+/gu, ' '));
    return held;
  });
  return texts;
}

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

export interface PuniRecordLeak {
  readonly code: 'host-path' | 'credential' | 'address';
  readonly problem: string;
}

/** A credential and an address are never quoted. */
export function leakIn(value: object, roots: readonly string[]): PuniRecordLeak | undefined {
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
    ? {
        code: 'address',
        problem:
          'it holds an IPv4 address, or a number in four parts that looks like one; name a host or a work item in words',
      }
    : undefined;
}
