import type { PuniObservedLogin } from '@puni-monorepo/shared-ports';

export function accountOf(email: unknown): Pick<PuniObservedLogin, 'account'> {
  if (typeof email !== 'string' || email === '') return {};
  const hash = new Bun.CryptoHasher('sha256').update(email.toLowerCase()).digest('hex');
  return { account: `sha256:${hash.slice(0, 16)}` };
}
