import {
  calculateJwkThumbprint,
  decodeProtectedHeader,
  importJWK,
  type JWK,
  type JWTPayload,
  jwtVerify,
} from 'jose';
import { describeCause, type PuniValueOrProblem } from '@puni-monorepo/shared-failures';
import type { PuniDpopProofRepository, PuniDpopProofUse } from '@puni-monorepo/user-platform-ports';

/** As oauth-provider accepts them by default. */
export const dpopSigningAlgorithms = ['EdDSA', 'ES256', 'ES512', 'PS256', 'RS256'] as const;
const proofMaxAgeSeconds = 300;
const futureSkewSeconds = 5;
const maxProofIdLength = 512;
const privateKeyFields = ['d', 'p', 'q', 'dp', 'dq', 'qi', 'oth', 'k', 'priv'];

interface PuniDpopProofRequest {
  /** The DPoP header's value; absent where the request had none. */
  readonly proof: string | undefined;
  readonly method: string;
  /** The endpoint's address under auth's own URL, never the request's. */
  readonly address: string;
  /** The thumbprint the proof's key must have. */
  readonly expectedThumbprint: string;
  readonly now: Date;
}

/** Origin and path, as the plugin compares them. */
function addressOf(text: string): PuniValueOrProblem<string> {
  if (!URL.canParse(text)) return { problem: 'DPoP proof htu is invalid' };
  const parsed = new URL(text);
  if (parsed.hash !== '') return { problem: 'DPoP proof htu must not contain a fragment' };
  return { value: `${parsed.origin}${parsed.pathname}` };
}

interface PuniProofHeader {
  readonly alg: string;
  readonly jwk: JWK;
}

// jose types the header's jwk, but passes on whatever JSON the proof holds there, null too.
const isKeyObject = (value: unknown): value is JWK =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function headerOf(proof: string): PuniValueOrProblem<PuniProofHeader> {
  let header: ReturnType<typeof decodeProtectedHeader>;
  try {
    header = decodeProtectedHeader(proof);
  } catch (cause) {
    // jose names what is wrong with the header, as the plugin passes on.
    return { problem: describeCause(cause) };
  }
  if (header.typ !== 'dpop+jwt') return { problem: 'DPoP proof typ must be "dpop+jwt"' };
  const { alg, jwk } = header;
  if (alg === undefined || alg === 'none' || alg.startsWith('HS')) {
    return { problem: 'DPoP proof must use an asymmetric JWS algorithm' };
  }
  if (!(dpopSigningAlgorithms as readonly string[]).includes(alg)) {
    return { problem: 'DPoP proof uses an unsupported JWS algorithm' };
  }
  if (!isKeyObject(jwk)) {
    return { problem: 'DPoP proof header must include a public jwk' };
  }
  if (jwk.kty === 'oct') return { problem: 'DPoP proof jwk must be asymmetric' };
  if (privateKeyFields.some((field) => field in jwk)) {
    return { problem: 'DPoP proof jwk must not contain private key material' };
  }
  return { value: { alg, jwk } };
}

async function verifiedPayload(
  proof: string,
  { alg, jwk }: PuniProofHeader,
): Promise<PuniValueOrProblem<JWTPayload>> {
  try {
    const key = await importJWK(jwk, alg);
    return { value: (await jwtVerify(proof, key, { typ: 'dpop+jwt' })).payload };
  } catch (cause) {
    // A key or signature jose refuses, which the plugin also answers with jose's text.
    return { problem: describeCause(cause) };
  }
}

// A claim of another type is absent, so `1` and `"1"` are never two proof ids of one key.
const textClaim = (payload: JWTPayload, claim: string) => {
  const value = payload[claim];
  return typeof value === 'string' && value !== '' ? value : undefined;
};

const numberClaim = (payload: JWTPayload, claim: string) => {
  const value = payload[claim];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
};

/**
 * oauth-provider's check of a token request's DPoP proof (RFC 9449 4.3), which auth's own token
 * endpoint cannot call, in its order and with its texts. `htu` is compared with the endpoint's
 * address under PUNI_AUTH_URL, since a server in front of auth forwards with its own host. What it
 * answers is the proof's use, which `spendDpopProof` records once the code it redeems is spent.
 */
export async function verifyDpopProof(
  request: PuniDpopProofRequest,
): Promise<PuniValueOrProblem<PuniDpopProofUse>> {
  const { proof } = request;
  if (proof === undefined) return { problem: 'DPoP proof header is required' };
  if (proof.split('.').length !== 3) return { problem: 'DPoP proof must be a compact JWT' };
  const header = headerOf(proof);
  if (header.value === undefined) return header;
  const { value: payload, problem } = await verifiedPayload(proof, header.value);
  if (payload === undefined) return { problem };
  const [htm, htu, jti] = ['htm', 'htu', 'jti'].map((claim) => textClaim(payload, claim));
  const iat = numberClaim(payload, 'iat');
  if (htm === undefined || htu === undefined || jti === undefined || iat === undefined) {
    return { problem: 'DPoP proof must include htm, htu, jti, and iat claims' };
  }
  if (jti.length > maxProofIdLength) return { problem: 'DPoP proof jti is too large' };
  if (htm.toUpperCase() !== request.method.toUpperCase()) {
    return { problem: 'DPoP proof htm does not match the request method' };
  }
  const [expected, given] = [addressOf(request.address), addressOf(htu)];
  if (expected.value === undefined) return expected;
  if (given.value === undefined) return given;
  if (given.value !== expected.value) {
    return { problem: 'DPoP proof htu does not match the request URL' };
  }
  const nowSeconds = Math.floor(request.now.getTime() / 1000);
  if (iat > nowSeconds + futureSkewSeconds || nowSeconds - iat > proofMaxAgeSeconds) {
    return { problem: 'DPoP proof iat is outside the accepted window' };
  }
  const keyThumbprint = await calculateJwkThumbprint(header.value.jwk, 'sha256');
  if (keyThumbprint !== request.expectedThumbprint) {
    return { problem: 'DPoP proof key does not match the bound token' };
  }
  const expiresAt = new Date((iat + proofMaxAgeSeconds + 1) * 1000);
  return { value: { keyThumbprint, proofId: jti, expiresAt } };
}

/** Records `use`, refusing a proof whose key used its `jti` before. */
export async function spendDpopProof(
  dpopProofs: PuniDpopProofRepository,
  use: PuniDpopProofUse,
): Promise<PuniValueOrProblem<PuniDpopProofUse>> {
  const recorded = await dpopProofs.recordUse(use);
  if (recorded === 'replay') return { problem: 'DPoP proof jti has already been used' };
  return { value: use };
}
