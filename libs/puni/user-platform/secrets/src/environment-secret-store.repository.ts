import type {
  PuniClock,
  PuniSecretLease,
  PuniSecretReference,
  PuniSecretStore,
} from '@puni-monorepo/user-platform-ports';
import type { PuniSecretSettings } from './contract';
import {
  PuniSecretLeaseRefused,
  PuniSecretMissing,
  PuniSecretNotWritable,
  PuniSecretPathRefused,
} from './failures';

const word = '[a-z0-9]+(?:-[a-z0-9]+)*';
const secretPath = new RegExp(`^${word}(?:/${word})*$`, 'u');

/** The variables of a path's versions, without the number each ends with. */
function variablePrefixOf(path: string): string {
  if (!secretPath.test(path)) throw new PuniSecretPathRefused({ details: { path } });
  const name = path.toUpperCase().replaceAll('/', '__').replaceAll('-', '_');
  return `PUNI_SECRET_${name}__V`;
}

/**
 * Reads the environment at each call and never writes it: a key is rotated by adding the variable
 * of its next version beside the earlier ones, which what they encrypted still needs.
 */
export function createEnvironmentSecretStore({
  secretSettings: { environment, leaseSeconds },
  clock,
}: {
  readonly secretSettings: Pick<PuniSecretSettings, 'environment' | 'leaseSeconds'>;
  readonly clock: PuniClock;
}): PuniSecretStore {
  const newestVersionOf = (prefix: string): number => {
    const versions = Object.entries(environment)
      .filter(([variable, value]) => variable.startsWith(prefix) && (value ?? '') !== '')
      .map(([variable]) => variable.slice(prefix.length))
      .filter((version) => /^[1-9]\d*$/u.test(version));
    return Math.max(0, ...versions.map(Number));
  };
  const read = ({ path, version }: PuniSecretReference) => {
    const prefix = variablePrefixOf(path);
    const found = version ?? newestVersionOf(prefix);
    const value = environment[`${prefix}${String(found)}`];
    if (value === undefined || value === '') {
      const variable = `${prefix}${version === undefined ? '1' : String(version)}`;
      throw new PuniSecretMissing({ details: { path, variable } });
    }
    return { value, version: found };
  };
  const leaseOf = (id: string): PuniSecretLease => ({
    id,
    expiresAt: new Date(clock.now().getTime() + leaseSeconds * 1000),
  });
  return {
    // eslint-disable-next-line @typescript-eslint/require-await -- a refusal rejects, as of a store that waits
    async get(reference) {
      const { value, version } = read(reference);
      return { value, version, lease: leaseOf(`${reference.path}@${String(version)}`) };
    },
    // eslint-disable-next-line @typescript-eslint/require-await -- as above
    async put(path) {
      const prefix = variablePrefixOf(path);
      const variable = `${prefix}${String(newestVersionOf(prefix) + 1)}`;
      throw new PuniSecretNotWritable({ details: { path, variable } });
    },
    // eslint-disable-next-line @typescript-eslint/require-await -- as above
    async renew({ id, expiresAt }) {
      const [path = '', version] = id.split('@');
      if (expiresAt <= clock.now()) {
        const problem = 'it has lapsed; read the secret again';
        throw new PuniSecretLeaseRefused({ details: { lease: id, problem } });
      }
      read({ path, version: Number(version) });
      return leaseOf(id);
    },
    release: () => Promise.resolve(),
  };
}
