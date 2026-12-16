import { DiBag } from 'di-bag';
import {
  createAuthServer,
  createIntrospectionClient,
  createJwksSource,
} from '@puni-monorepo/user-platform-outbound';
import type { PuniClock } from '@puni-monorepo/user-platform-ports';
import { createGateway } from '@puni-monorepo/user-platform-realtime';
import { secretsModule } from '@puni-monorepo/user-platform-secrets';
import { createVerifier, verifyRequest } from '@puni-monorepo/user-platform-verifier';
import { readClientKey } from './client-key';
import { logFailure } from './log-failure';
import { readGatewaySettings } from './settings';
import { createGatewayHttpApp, socketPath } from './transport/http-app';

/** `PUNI_SECRET_GW__CLIENT_KEY__V1` in the environment SecretStore: a private JWK. */
const clientKeyPath = 'gw/client-key';
const secretLeaseSeconds = 3600;
const systemClock: PuniClock = { now: () => new Date() };
const shared = 'singleton:one-per-container-tree';

/** The gateway as `variables` set it up; nothing listens until the caller says so. */
export async function composeGateway(variables: Readonly<Record<string, string | undefined>>) {
  const settings = readGatewaySettings(variables);
  const clock = systemClock;
  const container = DiBag.createBuilder()
    .withInstalledModules([secretsModule])
    .withServices({
      secretSettings: DiBag.providerWithLifetime({
        provider: () => ({
          // Read only by the module's column envelopes, which the gateway, owning no data, never
          // resolves.
          columnKeyPath: 'gw/no-column-key',
          leaseSeconds: secretLeaseSeconds,
          environment: variables,
        }),
        lifetime: shared,
      }),
      clock: DiBag.providerWithLifetime({ provider: () => clock, lifetime: shared }),
    })
    .buildContainer();
  const secretStore = container.resolve('secretStore');
  const clientKey = await readClientKey({ secretStore, clock }, clientKeyPath);
  const authServer = createAuthServer({ issuer: settings.authUrl });
  const verifier = createVerifier({
    jwksSource: createJwksSource({ authServer }),
    introspectionClient: createIntrospectionClient({
      authServer,
      clientId: settings.clientId,
      clientKey,
    }),
    clock,
    issuer: settings.authUrl,
    resource: settings.gatewayUrl,
    bearerMcpResources: [],
  });
  const gateway = createGateway({
    verifyAuthFrame: (request, permission, target) =>
      verifyRequest(verifier, request, permission, target),
    // A later frame presents the proof its socket's auth frame gave, which the verifier took once
    // then and only that socket holds, so it is not refused as taken before.
    verifyLaterFrame: (request, permission, target) =>
      verifyRequest(
        { ...verifier, proofs: { expiries: new Map(), nextSweepAt: 0 } },
        request,
        permission,
        target,
      ),
    ids: { unique: () => crypto.randomUUID() },
    clock,
    socketAddress: `${settings.gatewayUrl}${socketPath}`,
    logFailure,
  });
  const http = createGatewayHttpApp({
    gateway,
    feOrigin: settings.authUrl,
    authDeadlineMilliseconds: settings.authDeadlineMilliseconds,
    isAuthAnswering: async () => {
      const address = await authServer.endpointOf('jwks_uri');
      const answer = await authServer.send(address, { headers: { accept: 'application/json' } });
      return answer.ok;
    },
  });
  return { http, port: settings.port, gateway };
}
