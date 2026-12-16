import { type } from 'arktype';
import { calculateJwkThumbprint } from 'jose';
import type {
  PuniClock,
  PuniKeyHandle,
  PuniPublicJwk,
  PuniSecretStore,
} from '@puni-monorepo/user-platform-ports';
import { PuniClientKeyRefused } from './failures';

const privateJwk = type('string.json.parse').to(
  type({ kty: "'EC'", crv: "'P-256'", x: 'string > 0', y: 'string > 0', d: 'string > 0' }).or({
    kty: "'OKP'",
    crv: "'Ed25519'",
    x: 'string > 0',
    d: 'string > 0',
  }),
);

/** WebCrypto's own parameter: no call reads the private key back. */
const extractable = false;

interface PuniImportedKey {
  readonly alg: PuniKeyHandle['alg'];
  readonly publicJwk: PuniPublicJwk;
  readonly privateKey: CryptoKey;
}

async function importClientKey(path: string, value: string): Promise<PuniImportedKey> {
  const jwk = privateJwk(value);
  if (jwk instanceof type.errors) {
    // The summary would repeat what it read of the secret.
    const problem = 'it is no private JWK of a P-256 or an Ed25519 key';
    throw new PuniClientKeyRefused({ details: { path, problem } });
  }
  if (jwk.kty === 'EC') {
    const { kty, crv, x, y, d } = jwk;
    const algorithm = { name: 'ECDSA', namedCurve: 'P-256' };
    const privateKey = await crypto.subtle.importKey(
      'jwk',
      { kty, crv, x, y, d },
      algorithm,
      extractable,
      ['sign'],
    );
    return { alg: 'ES256', publicJwk: { kty, crv, x, y }, privateKey };
  }
  const { kty, crv, x, d } = jwk;
  const privateKey = await crypto.subtle.importKey(
    'jwk',
    { kty, crv, x, d },
    { name: 'Ed25519' },
    extractable,
    ['sign'],
  );
  return { alg: 'EdDSA', publicJwk: { kty, crv, x }, privateKey };
}

/**
 * The gateway's client key, read from the SecretStore at `path` and read again once its lease has
 * lapsed, so a new version is taken without a restart; it must stay of the same algorithm.
 */
export async function readClientKey(
  { secretStore, clock }: { readonly secretStore: PuniSecretStore; readonly clock: PuniClock },
  path: string,
): Promise<PuniKeyHandle> {
  let secret = await secretStore.get({ path });
  let key = await importClientKey(path, secret.value);
  const { alg } = key;
  const currentKey = async () => {
    if (clock.now() < secret.lease.expiresAt) return key;
    secret = await secretStore.get({ path });
    const next = await importClientKey(path, secret.value);
    if (next.alg !== alg) {
      const problem = `version ${String(secret.version)} is a key of ${next.alg}, not ${alg}; start the gateway again`;
      throw new PuniClientKeyRefused({ details: { path, problem } });
    }
    key = next;
    return key;
  };
  const algorithm = alg === 'ES256' ? { name: 'ECDSA', hash: 'SHA-256' } : { name: 'Ed25519' };
  return {
    alg,
    async sign(bytes) {
      const { privateKey } = await currentKey();
      return new Uint8Array(await crypto.subtle.sign(algorithm, privateKey, new Uint8Array(bytes)));
    },
    thumbprint: async () => calculateJwkThumbprint((await currentKey()).publicJwk),
    publicJwk: async () => (await currentKey()).publicJwk,
  };
}
