import { type } from 'arktype';
import { PuniStoreConfigRefused } from './failures';

const storeConfig = type({ dialect: "'sqlite' = 'sqlite'", file: 'string > 0' }).or({
  dialect: "'postgres'",
  url: type(/^postgres(?:ql)?:\/\//u).describe('a postgres:// or postgresql:// URL'),
});

export type PuniStoreConfig = typeof storeConfig.infer;

/** No value is repeated in the failure, since the URL of a database may hold its password. */
export function readStoreConfig(given: unknown): PuniStoreConfig {
  const config = storeConfig(given);
  if (!(config instanceof type.errors)) return config;
  throw new PuniStoreConfigRefused({
    details: {
      problems: [...config].map(({ path, expected }) =>
        path.length === 0 ? `it must be ${expected}` : `${path.join('.')} must be ${expected}`,
      ),
    },
  });
}
