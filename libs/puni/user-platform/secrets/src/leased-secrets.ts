import type {
  PuniClock,
  PuniSecretReference,
  PuniSecretStore,
} from '@puni-monorepo/user-platform-ports';

type LeasedSecret = Awaited<ReturnType<PuniSecretStore['get']>>;

/** Reads through the store, and fetches a secret again only once its lease has lapsed. */
export function createLeasedSecretReader({
  secretStore,
  clock,
}: {
  readonly secretStore: Pick<PuniSecretStore, 'get'>;
  readonly clock: PuniClock;
}): (reference: PuniSecretReference) => Promise<LeasedSecret> {
  const leased = new Map<string, LeasedSecret>();
  return async (reference) => {
    const key = `${reference.path}@${String(reference.version ?? 'newest')}`;
    const known = leased.get(key);
    if (known !== undefined && clock.now() < known.lease.expiresAt) return known;
    const secret = await secretStore.get(reference);
    leased.set(key, secret);
    return secret;
  };
}
