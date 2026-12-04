import type { ObservedLogin } from '@puni-monorepo/shared-ports';

/** The account `email` names, as {@link ObservedLogin} keeps one, or none where it is no address. */
export function accountOf(email: unknown): Pick<ObservedLogin, 'account'> {
  if (typeof email !== 'string' || email === '') return {};
  const hash = new Bun.CryptoHasher('sha256').update(email.toLowerCase()).digest('hex');
  return { account: `sha256:${hash.slice(0, 16)}` };
}
