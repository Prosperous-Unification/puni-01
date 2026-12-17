import { calculateJwkThumbprint } from 'jose';
import type { PuniKeyHandle } from '@puni-monorepo/user-platform-ports';
import type { PuniClientPrivateJwk } from './settings';

const ecdsa = { name: 'ECDSA', namedCurve: 'P-256' } as const;
const isExtractable = false;

/** The key imported once, not extractable, so that no call reads its private half again. */
export async function importClientKey(jwk: PuniClientPrivateJwk): Promise<PuniKeyHandle> {
  const privateKey = await crypto.subtle.importKey('jwk', jwk, ecdsa, isExtractable, ['sign']);
  const publicJwk = { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y } as const;
  return {
    alg: 'ES256',
    // WebCrypto's ECDSA signature is r and s side by side, the form JWS writes.
    sign: async (bytes) =>
      new Uint8Array(
        await crypto.subtle.sign({ ...ecdsa, hash: 'SHA-256' }, privateKey, new Uint8Array(bytes)),
      ),
    thumbprint: () => calculateJwkThumbprint(publicJwk),
    publicJwk: () => Promise.resolve(publicJwk),
  };
}
