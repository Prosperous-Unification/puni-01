import type { PuniDnsAnswer, PuniDnsResolver } from '@puni-monorepo/user-platform-ports';

/** The records of each name, read at every lookup, so a test changes them as it goes. */
interface PuniTestDnsRecords {
  readonly txt?: ReadonlyMap<string, readonly string[]>;
  readonly addresses?: ReadonlyMap<string, readonly string[]>;
}

function answerOf(records: readonly string[] | undefined): Promise<PuniDnsAnswer> {
  return Promise.resolve(
    records === undefined || records.length === 0
      ? { outcome: 'missing' }
      : { outcome: 'found', records },
  );
}

export function createTestDnsResolver({ txt, addresses }: PuniTestDnsRecords): PuniDnsResolver {
  return {
    txt: (name) => answerOf(txt?.get(name)),
    resolve: (host) => answerOf(addresses?.get(host)),
  };
}
