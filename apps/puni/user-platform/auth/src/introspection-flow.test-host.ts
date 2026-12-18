import { randomUUID } from 'node:crypto';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import type { PuniGrant, PuniTarget } from '@puni-monorepo/user-platform-domain';
import type { PuniClock } from '@puni-monorepo/user-platform-ports';
import { openMembershipFlow } from './membership-flow.test-host';
import { openTokenFlow } from './token-endpoint.test-host';

const authUrl = 'http://auth.example.test';
const introspectionAddress = `${authUrl}/api/auth/oauth/introspect`;
const resource = 'https://mcp.example.test/mcp';
/** The client of the MCP server, which the resources setting names as its audience's. */
const serverClient = 'mcp-server';
/** The client of the gateway, where the flow names one. */
const gatewayClient = 'gateway-server';
const assertionType = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';

type Fields = Readonly<Record<string, string>>;

/**
 * Auth whose resource `resource` names `serverClient` as its server's client, and, where
 * `gatewayUrl` is given, whose gateway it is, with `gatewayClient`. Ada is an admin of the
 * fixtures' organization, and delegates to agents of a client that registered itself; the resource
 * servers' clients, whose registration is 060.8's, are fixture rows that prove themselves by
 * private_key_jwt.
 */
export async function openIntrospectionFlow(
  dialect: 'sqlite' | 'postgres',
  { gatewayUrl, clock }: { readonly gatewayUrl?: string; readonly clock?: PuniClock } = {},
) {
  const resources = {
    [resource]: { claims: {}, introspectionClient: serverClient },
    ...(gatewayUrl && { [gatewayUrl]: { claims: {}, introspectionClient: gatewayClient } }),
  };
  const flow = await openTokenFlow(dialect, {
    ...(clock && { clock }),
    more: {
      PUNI_AUTH_RESOURCES: JSON.stringify(resources),
      ...(gatewayUrl && { PUNI_AUTH_GATEWAY_URL: gatewayUrl }),
    },
  });
  const members = await openMembershipFlow(flow);
  const { organization } = members;
  await flow.join({ organization: organization.id, person: flow.ada.id, role: 'admin' });
  const { adapter } = await flow.auth.$context;

  /** A client that proves itself by a key of its own, as oauth-provider stores one. */
  const addKeyClient = async (clientId: string) => {
    const { privateKey, publicKey } = await generateKeyPair('ES256');
    const now = new Date();
    await adapter.create({
      model: 'oauthClient',
      // eslint-disable-next-line id-denylist -- better-auth's adapter names the row so
      data: {
        clientId,
        redirectUris: [],
        tokenEndpointAuthMethod: 'private_key_jwt',
        jwks: JSON.stringify({ keys: [{ ...(await exportJWK(publicKey)), alg: 'ES256' }] }),
        createdAt: now,
        updatedAt: now,
      },
    });
    /** A client assertion of RFC 7523 for `audience`, the introspection endpoint where none is named. */
    const assert = (audience = introspectionAddress) =>
      new SignJWT({ jti: randomUUID() })
        .setProtectedHeader({ alg: 'ES256' })
        .setIssuer(clientId)
        .setSubject(clientId)
        .setAudience(audience)
        .setIssuedAt()
        .setExpirationTime('1m')
        .sign(privateKey);
    return { clientId, assert };
  };
  const server = await addKeyClient(serverClient);
  const gatewayServer = await addKeyClient(gatewayClient);
  const agentClient = await flow.registerClient('none');

  /** A delegation of Ada's in the organization to its notes server, with `changes`. */
  const addDelegation = (changes: Partial<PuniGrant> = {}) =>
    flow.addDelegation(agentClient, {
      organization: organization.id,
      targets: [`org:${organization.id}/mcp:notes` as PuniTarget],
      ...changes,
    });

  /** Redeems a code of `grant` at auth's token endpoint, for its access and refresh tokens. */
  const issue = async (grant: PuniGrant, headers: Fields = {}) => {
    const fields = flow.codeFields(agentClient, await flow.writeCode(grant));
    const answer = await flow.askToken(fields, headers);
    if (!answer.ok) throw new Error(`the code was refused: ${await answer.text()}`);
    const { access_token: access, refresh_token: refresh } = (await answer.json()) as Record<
      string,
      string
    >;
    return { access: access ?? '', refresh: refresh ?? '' };
  };

  /**
   * Asks the introspection endpoint about `token`, and to decide `action` where given; `fields`
   * replace the client's credentials.
   */
  const introspect = async (
    token: string,
    {
      as = server,
      fields,
      action = {},
    }: {
      readonly as?: typeof server;
      readonly fields?: Fields;
      readonly action?: { readonly permission?: string; readonly target?: string };
    } = {},
  ) => {
    const credentials = fields ?? {
      client_assertion_type: assertionType,
      client_assertion: await as.assert(),
    };
    const answer = await flow.http.handle(
      new Request(introspectionAddress, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token, ...action, ...credentials }),
      }),
    );
    return {
      status: answer.status,
      cacheControl: answer.headers.get('cache-control'),
      body: (await answer.json()) as Record<string, unknown>,
    };
  };

  return {
    ...flow,
    members,
    organization,
    resource,
    server,
    gatewayServer,
    agentClient,
    addKeyClient,
    addDelegation,
    issue,
    introspect,
    /** Rotates `refresh` once, at auth's token endpoint, for the agent's client. */
    rotate: (refresh: string) =>
      flow.askToken({
        grant_type: 'refresh_token',
        client_id: agentClient.client_id,
        refresh_token: refresh,
      }),
  };
}
