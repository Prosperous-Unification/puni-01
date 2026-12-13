/** The public half of a key, in the members RFC 7638 takes its thumbprint from. */
export type PuniPublicJwk =
  | { readonly kty: 'EC'; readonly crv: 'P-256'; readonly x: string; readonly y: string }
  | { readonly kty: 'OKP'; readonly crv: 'Ed25519'; readonly x: string };

/**
 * A key that signs without being read: no call returns private key material, so a file can give way
 * to an agent or a hardware key and no caller changes.
 */
export interface PuniKeyHandle {
  readonly alg: 'ES256' | 'EdDSA';
  /** The signature as JWS writes it, not DER. */
  sign(bytes: Uint8Array): Promise<Uint8Array>;
  /** The RFC 7638 SHA-256 thumbprint in base64url, as `cnf.jkt` and `dpop_jkt` carry it. */
  thumbprint(): Promise<string>;
  publicJwk(): Promise<PuniPublicJwk>;
}
