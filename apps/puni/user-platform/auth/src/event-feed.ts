import {
  type PuniSsoLinkPorts,
  type PuniSsoResolverPorts,
  type PuniSsoSignIn,
  resolveSsoUser,
  tellSsoLink,
} from '@puni-monorepo/user-platform-identity';
import {
  feedHeadCursor,
  feedRecordsAfter,
  pruneFeedEvents,
  topicRecordsAfter,
} from '@puni-monorepo/user-platform-organizations';
import type { PuniClock, PuniEventFeed } from '@puni-monorepo/user-platform-ports';
import { gatewayCommandsOf, type PuniDelegationServices } from './delegation-requests';
import type { PuniIntrospectionEndpoint } from './introspection-endpoint';
import type { PuniAuthSettings } from './settings';
import type { PuniFeedRequests } from './transport/events';

/** The services the event feed reads, by their names in auth's container. */
interface PuniFeedServices {
  resolve(name: 'eventFeed'): PuniEventFeed;
  resolve(name: 'clock'): PuniClock;
}

/**
 * The feed's requests and the gateway's commands, served to the client the resources setting names for the
 * gateway's resource, and the daily job's pruning of its events.
 */
export function eventFeedOf(
  { gatewayUrl, resources }: Pick<PuniAuthSettings, 'gatewayUrl' | 'resources'>,
  services: () => PuniFeedServices & PuniDelegationServices,
  introspectionEndpoint: PuniIntrospectionEndpoint,
) {
  const reading = () => ({ eventFeed: services().resolve('eventFeed') });
  const requests: PuniFeedRequests = {
    readerClient: gatewayUrl === undefined ? undefined : resources[gatewayUrl]?.introspectionClient,
    recordsAfter: (cursor) => feedRecordsAfter(reading(), { cursor }),
    topicRecordsAfter: (topic, sequence) => topicRecordsAfter(reading(), { topic, sequence }),
    headCursor: () => feedHeadCursor(reading()),
    answerCommand: gatewayCommandsOf(services, introspectionEndpoint),
  };
  const prune = () =>
    pruneFeedEvents({ clock: services().resolve('clock'), eventFeed: reading().eventFeed });
  return { requests, prune };
}

/**
 * Resolves an SSO sign-in and, where it links its person to the connection for the first time,
 * tells the connection's organization of their linked state.
 */
export function resolvingSsoLinks(ports: () => PuniSsoResolverPorts & PuniSsoLinkPorts) {
  return async (signIn: PuniSsoSignIn) => {
    const resolution = await resolveSsoUser(ports(), signIn);
    if (resolution.outcome === 'link') {
      const { connection } = signIn;
      await tellSsoLink(ports(), { person: resolution.person, connection });
    }
    return resolution;
  };
}
