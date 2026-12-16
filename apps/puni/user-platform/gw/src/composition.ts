import { DiBag } from 'di-bag';
import {
  createAuthServer,
  createFeedClient,
  createIntrospectionClient,
  createJwksSource,
} from '@puni-monorepo/user-platform-outbound';
import type { PuniClock } from '@puni-monorepo/user-platform-ports';
import {
  createFeedTail,
  createGateway,
  recheckSockets,
  stopTail,
  tailFeed,
} from '@puni-monorepo/user-platform-realtime';
import { secretsModule } from '@puni-monorepo/user-platform-secrets';
import { createVerifier, verifyRequest } from '@puni-monorepo/user-platform-verifier';
import { readClientKey } from './client-key';
import { forwardCommandsBy } from './command-forwarding';
import { logFailure } from './log-failure';
import { readGatewaySettings } from './settings';
import { createGatewayHttpApp, socketPath } from './transport/http-app';

/** `PUNI_SECRET_GW__CLIENT_KEY__V1` in the environment SecretStore: a private JWK. */
const clientKeyPath = 'gw/client-key';
const secretLeaseSeconds = 3600;
const systemClock: PuniClock = { now: () => new Date() };
const shared = 'singleton:one-per-container-tree';
/** The verifier's cache window, at its most, in which a revoked grant's socket is closed. */
const windowMilliseconds = 2000;
/** How often the backstop asks auth about each socket: twice a window, so one answer fits in it. */
const backstopMilliseconds = windowMilliseconds / 2;
/** How long the gateway waits before it reads a feed stream again that broke or brought nothing. */
const feedPauseMilliseconds = 1000;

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
  const { clientId } = settings;
  const verifierOptions = {
    jwksSource: createJwksSource({ authServer }),
    introspectionClient: createIntrospectionClient({ authServer, clientId, clientKey }),
    clock,
    issuer: settings.authUrl,
    resource: settings.gatewayUrl,
    bearerMcpResources: [],
  };
  const verifier = createVerifier({ ...verifierOptions, cacheMilliseconds: windowMilliseconds });
  // No cached answer: a socket's grant revoked a moment after a frame's check is seen at once.
  const backstopVerifier = createVerifier({ ...verifierOptions, cacheMilliseconds: 0 });
  const feedClient = createFeedClient({
    issuer: settings.authUrl,
    authServer,
    clientId,
    clientKey,
  });
  // A check after the auth frame presents the proof that frame gave, which the verifier took once
  // then and only that socket holds, so it is not refused as taken before.
  const proofsTakenOnce = () => ({ expiries: new Map<string, number>(), nextSweepAt: 0 });
  const gateway = createGateway({
    verifyAuthFrame: (request, permission, target) =>
      verifyRequest(verifier, request, permission, target),
    verifyLaterFrame: (request, permission, target) =>
      verifyRequest({ ...verifier, proofs: proofsTakenOnce() }, request, permission, target),
    recheckSocket: (request, permission, target) =>
      verifyRequest(
        { ...backstopVerifier, proofs: proofsTakenOnce() },
        request,
        permission,
        target,
      ),
    windowMilliseconds,
    readTopic: (topic, after) => feedClient.readTopic(topic, after),
    forwardCommand: forwardCommandsBy(feedClient),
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
  return {
    http,
    port: settings.port,
    gateway,
    /**
     * Tails auth's feed and fans it out until `stop`; `opened` settles once auth answered the
     * first stream, from which on no event committed is missed.
     */
    startFeed: () => {
      const tail = createFeedTail();
      const pause = () => Bun.sleep(feedPauseMilliseconds);
      const { promise: opened, resolve: markOpened } = Promise.withResolvers<undefined>();
      const reader = {
        streamAfter: async (cursor: number | 'head') => {
          const stream = await feedClient.streamAfter(cursor);
          if (stream.outcome === 'records') markOpened(undefined);
          return stream;
        },
      };
      void tailFeed(gateway, tail, { reader, pause });
      return {
        opened,
        stop: () => {
          stopTail(tail);
        },
      };
    },
    /** Asks auth about every socket twice a window, until the function it answers is called. */
    startBackstop: () => {
      const timer = setInterval(() => {
        void recheckSockets(gateway);
      }, backstopMilliseconds);
      return () => {
        clearInterval(timer);
      };
    },
  };
}
