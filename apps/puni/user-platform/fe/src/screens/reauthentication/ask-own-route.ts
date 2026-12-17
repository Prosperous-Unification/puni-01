import type { PuniReauthenticationWay } from '@puni-monorepo/user-platform-contracts';
import { authClient } from '../../auth-client';
import { describeRefusal } from '../sign-in/ask-auth';

/** A refusal reads `name: what is wrong`; one that asks for a re-authentication names its ways. */
export type PuniOwnRouteAnswer<Body> =
  | { readonly body: Body }
  | {
      readonly refusal: string;
      readonly reauthenticationWays?: readonly PuniReauthenticationWay[];
    };

const knownWays: readonly PuniReauthenticationWay[] = ['password', 'sign-in'];

/** The ways a refusal of auth offers to prove the person again, where it asks for that. */
function reauthenticationWaysOf(failure: object): readonly PuniReauthenticationWay[] | undefined {
  if (!('error' in failure) || failure.error !== 'reauthentication-required') return undefined;
  const named = 'ways' in failure && Array.isArray(failure.ways) ? failure.ways : [];
  return knownWays.filter((way) => named.includes(way));
}

export async function askOwnRoute<Body>(
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  path: string,
  {
    body,
    query,
  }: { readonly body?: object; readonly query?: Readonly<Record<string, string>> } = {},
): Promise<PuniOwnRouteAnswer<Body>> {
  const { data: answered, error } = await authClient.$fetch<Body>(path, {
    method,
    baseURL: window.location.origin,
    ...(body !== undefined && { body }),
    ...(query !== undefined && { query }),
  });
  if (error === null) return { body: answered };
  const name = 'error' in error && typeof error.error === 'string' ? `${error.error}: ` : '';
  const refusal = `${name}${describeRefusal(error)}`;
  const reauthenticationWays = reauthenticationWaysOf(error);
  return reauthenticationWays === undefined ? { refusal } : { refusal, reauthenticationWays };
}
