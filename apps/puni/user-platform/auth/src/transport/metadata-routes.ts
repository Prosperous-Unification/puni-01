import { Elysia } from 'elysia';
import { deviceCodeGrantType, dpopSigningAlgorithms } from '@puni-monorepo/user-platform-issuance';

/** RFC 8414's place for an issuer without a path, which auth's issuer is. */
const metadataPath = '/.well-known/oauth-authorization-server';

/**
 * Auth's RFC 8414 document. It names only endpoints auth answers, its own token, introspection and
 * revocation endpoints and none of those it disables, and every address in it is under `url`, never the
 * request's own, since a server in front of auth forwards to it.
 */
export function authorizationServerMetadataOf({
  url,
  authPath,
  endpointPaths: { tokenPath, introspectionPath, revocationPath },
  grantTypes,
  scopes,
}: {
  readonly url: string;
  readonly authPath: string;
  /** Of auth's own token, introspection and revocation endpoints. */
  readonly endpointPaths: {
    readonly tokenPath: string;
    readonly introspectionPath: string;
    readonly revocationPath: string;
  };
  readonly grantTypes: readonly string[];
  readonly scopes: readonly string[];
}) {
  const endpoint = (path: string) => `${url}${authPath}${path}`;
  const clientAuthMethods = ['client_secret_basic', 'client_secret_post', 'none'];
  return {
    issuer: url,
    authorization_endpoint: endpoint('/oauth2/authorize'),
    // RFC 7591, where an MCP client registers itself before it asks to authorize.
    registration_endpoint: endpoint('/oauth2/register'),
    token_endpoint: endpoint(tokenPath),
    ...(grantTypes.includes(deviceCodeGrantType) && {
      device_authorization_endpoint: endpoint('/device/code'),
    }),
    introspection_endpoint: endpoint(introspectionPath),
    introspection_endpoint_auth_methods_supported: ['private_key_jwt'],
    revocation_endpoint: endpoint(revocationPath),
    revocation_endpoint_auth_methods_supported: clientAuthMethods,
    jwks_uri: endpoint('/jwks'),
    scopes_supported: scopes,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: grantTypes,
    token_endpoint_auth_methods_supported: clientAuthMethods,
    code_challenge_methods_supported: ['S256'],
    dpop_signing_alg_values_supported: dpopSigningAlgorithms,
    // A client may name the address of its metadata document as its id (@better-auth/cimd).
    client_id_metadata_document_supported: true,
  };
}

export function createMetadataRoutes(document: ReturnType<typeof authorizationServerMetadataOf>) {
  return new Elysia().get(metadataPath, () => document);
}
