import {
  base64url,
  calculateJwkThumbprint,
  decodeProtectedHeader,
  importJWK,
  type JWK,
  type JWTPayload,
  jwtVerify,
} from 'jose';
import { describeCause, type PuniValueOrProblem } from '@puni-monorepo/shared-failures';

/** As auth's token endpoint binds tokens with them; a key bound there must prove itself here. */
const signingAlgorithms = ['EdDSA', 'ES256', 'ES512', 'PS256', 'RS256'];
const proofMaxAgeSeconds = 300;
const futureSkewSeconds = 5;
/** As auth's token endpoint bounds it, so that no proof makes the memory of proofs long. */
const mostProofIdLength = 512;
const privateKeyFields = ['d', 'p', 'q', 'dp', 'dq', 'qi', 'oth', 'k', 'priv'];

/**
 * The proofs this process took, until each is too old to be taken again. A second instance of the
 * server keeps its own, so a proof could be taken once by each.
 */
export interface PuniProofMemory {
  readonly expiries: Map<string, number>;
  nextSweepAt: number;
}

export interface PuniProofRequest {
  readonly proof: string | undefined;
  readonly method: string;
  /** Origin and path under the resource's own origin, never the request's host. */
  readonly address: string;
  readonly accessToken: string;
  /** What the token's `cnf.jkt` names. */
  readonly thumbprint: string;
  readonly nonce: string | undefined;
  readonly now: Date;
}

const isKeyObject = (value: unknown): value is JWK =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function keyOfHeader(proof: string): PuniValueOrProblem<{ alg: string; jwk: JWK }> {
  let header: ReturnType<typeof decodeProtectedHeader>;
  try {
    header = decodeProtectedHeader(proof);
  } catch (cause) {
    return { problem: `the DPoP proof has no readable header: ${describeCause(cause)}` };
  }
  const { typ, alg = '', jwk } = header;
  if (typ !== 'dpop+jwt') return { problem: 'the DPoP proof is not of the type dpop+jwt' };
  if (!signingAlgorithms.includes(alg)) {
    return { problem: `the DPoP proof is signed by ${alg || 'no algorithm'}, which is not taken` };
  }
  if (!isKeyObject(jwk) || jwk.kty === 'oct' || privateKeyFields.some((field) => field in jwk)) {
    return { problem: 'the DPoP proof names no public key of its own' };
  }
  return { value: { alg, jwk } };
}

async function thumbprintOf(jwk: JWK): Promise<PuniValueOrProblem<string>> {
  try {
    return { value: await calculateJwkThumbprint(jwk, 'sha256') };
  } catch (cause) {
    return { problem: `the DPoP proof's public key is malformed: ${describeCause(cause)}` };
  }
}

async function verifiedClaims(proof: string, alg: string, jwk: JWK) {
  try {
    const key = await importJWK(jwk, alg);
    return { value: (await jwtVerify(proof, key, { typ: 'dpop+jwt' })).payload };
  } catch (cause) {
    return { problem: `the DPoP proof's signature fails: ${describeCause(cause)}` };
  }
}

const textClaim = (claims: JWTPayload, name: string) => {
  const value = claims[name];
  return typeof value === 'string' && value !== '' ? value : undefined;
};

const addressOf = (text: string) => {
  if (!URL.canParse(text)) return undefined;
  const { origin, pathname } = new URL(text);
  return `${origin}${pathname}`;
};

async function tokenHashOf(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return base64url.encode(new Uint8Array(digest));
}

/** Remembers `key` until `expiresAt`; false where it is remembered already. */
function isFirstUse(
  memory: PuniProofMemory,
  key: string,
  { now, expiresAt }: { readonly now: number; readonly expiresAt: number },
) {
  if (now >= memory.nextSweepAt) {
    for (const [known, expiry] of memory.expiries) if (expiry <= now) memory.expiries.delete(known);
    memory.nextSweepAt = now + 30_000;
  }
  const known = memory.expiries.get(key);
  if (known !== undefined && known > now) return false;
  memory.expiries.set(key, expiresAt);
  return true;
}

/**
 * RFC 9449 4.3 for a resource server: the proof is of the token's key, for this method and address,
 * fresh, over this very token (`ath`), with the nonce the server gave where it gave one, and taken
 * once.
 */
export async function checkDpopProof(
  memory: PuniProofMemory,
  request: PuniProofRequest,
): Promise<string | undefined> {
  const { proof } = request;
  if (proof === undefined) return 'the request carries no DPoP proof';
  const header = keyOfHeader(proof);
  if (header.value === undefined) return header.problem;
  const { alg, jwk } = header.value;
  const thumbprint = await thumbprintOf(jwk);
  if (thumbprint.value === undefined) return thumbprint.problem;
  if (thumbprint.value !== request.thumbprint) {
    return 'the DPoP proof is made by another key than the token is bound to';
  }
  const { value: claims, problem } = await verifiedClaims(proof, alg, jwk);
  if (claims === undefined) return problem;
  const [htm, htu, jti, ath] = ['htm', 'htu', 'jti', 'ath'].map((name) => textClaim(claims, name));
  if (htm?.toUpperCase() !== request.method.toUpperCase()) {
    return 'the DPoP proof is made for another method';
  }
  if (htu === undefined || addressOf(htu) !== addressOf(request.address)) {
    return 'the DPoP proof is made for another address';
  }
  if (ath !== (await tokenHashOf(request.accessToken))) {
    return 'the DPoP proof is made for another access token';
  }
  if (request.nonce !== undefined && claims['nonce'] !== request.nonce) {
    return 'the DPoP proof carries another nonce than the server gave';
  }
  const now = Math.floor(request.now.getTime() / 1000);
  const { iat } = claims;
  if (iat === undefined || iat > now + futureSkewSeconds || now - iat > proofMaxAgeSeconds) {
    return 'the DPoP proof is not of now';
  }
  if (jti === undefined) return 'the DPoP proof has no jti';
  if (jti.length > mostProofIdLength) return 'the DPoP proof has a jti too long to keep';
  const times = { now: now * 1000, expiresAt: (iat + proofMaxAgeSeconds + 1) * 1000 };
  if (!isFirstUse(memory, `${request.thumbprint} ${jti}`, times)) {
    return 'the DPoP proof was taken before';
  }
  return undefined;
}
