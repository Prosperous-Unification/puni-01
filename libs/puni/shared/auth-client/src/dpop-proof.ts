import { base64url } from 'jose';
import type { PuniKeyHandle } from './key-handle';

const encodeJson = (value: unknown) => base64url.encode(JSON.stringify(value));

/** RFC 9449 4.2: `htu` is the address without its query and fragment. */
function targetOf(address: string): string {
  const url = new URL(address);
  url.search = '';
  url.hash = '';
  return url.href;
}

/** A DPoP proof JWT by `key`; `ath` binds it to `token` where one is given. */
export async function signDpopProof(
  key: PuniKeyHandle,
  proof: {
    readonly method: string;
    readonly address: string;
    readonly token?: string | undefined;
    readonly jti: string;
    readonly issuedAt: Date;
  },
): Promise<string> {
  const header = { typ: 'dpop+jwt', alg: key.alg, jwk: await key.publicJwk() };
  const tokenHash =
    proof.token === undefined
      ? undefined
      : new Uint8Array(
          await crypto.subtle.digest('SHA-256', new TextEncoder().encode(proof.token)),
        );
  const payload = {
    jti: proof.jti,
    htm: proof.method,
    htu: targetOf(proof.address),
    iat: Math.floor(proof.issuedAt.getTime() / 1000),
    ...(tokenHash && { ath: base64url.encode(tokenHash) }),
  };
  const signingInput = `${encodeJson(header)}.${encodeJson(payload)}`;
  const signature = await key.sign(new TextEncoder().encode(signingInput));
  return `${signingInput}.${base64url.encode(signature)}`;
}
