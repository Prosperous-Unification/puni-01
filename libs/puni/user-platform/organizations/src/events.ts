import {
  organizationEventOf,
  type PuniFeedRecord,
  type PuniOrganizationEventBody,
  type PuniTopic,
  readFeedRecord,
} from '@puni-monorepo/user-platform-contracts';
import type {
  PuniEventFeed,
  PuniFeedEvent,
  PuniFeedEvents,
  PuniFeedRead,
  PuniLinkedIdentityRepository,
  PuniMembershipRepository,
} from '@puni-monorepo/user-platform-ports';
import { PuniFeedEventUnreadable, PuniFeedTopicUnnamed } from './failures';

/** Queues `body` on the organization's topic of its kind, to append after every lock. */
export function queueOrganizationEvent(
  { feedEvents }: { readonly feedEvents: PuniFeedEvents },
  organization: string,
  body: PuniOrganizationEventBody,
): Promise<void> {
  const { value: event, problem } = organizationEventOf(organization, body);
  if (event === undefined) throw new PuniFeedTopicUnnamed({ details: { organization, problem } });
  return feedEvents.queue(event);
}

export interface PuniConnectionLinkPorts {
  readonly feedEvents: PuniFeedEvents;
  readonly linkedIdentities: Pick<PuniLinkedIdentityRepository, 'peopleOfConnection'>;
  readonly memberships: Pick<PuniMembershipRepository, 'byKey'>;
}

/**
 * Tells the organization of each member with an identity of `connection`, before a change that
 * unlinks them all; asked under organization:<id>, in the transaction of the change.
 */
export async function queueLinkedStatesOfConnection(
  ports: PuniConnectionLinkPorts,
  { organization, connection }: { readonly organization: string; readonly connection: string },
): Promise<void> {
  const people = [...(await ports.linkedIdentities.peopleOfConnection(connection))].sort();
  for (const person of people) {
    if ((await ports.memberships.byKey({ organization, person })) === undefined) continue;
    const body = { kind: 'linked-state-changed', payload: { person } } as const;
    await queueOrganizationEvent(ports, organization, body);
  }
}

export interface PuniFeedReadingPorts {
  readonly eventFeed: Pick<PuniEventFeed, 'allEvents' | 'topicEvents'>;
}

type PuniFeedRecords =
  { readonly records: readonly PuniFeedRecord[] } | { readonly outcome: 'resume-too-old' };

function recordOf(event: PuniFeedEvent): PuniFeedRecord {
  // As JSON again: SQLite's adapter reads a date written in the payload back as a Date.
  const payload: unknown = JSON.parse(JSON.stringify(event.payload));
  const { value, problem } = readFeedRecord({ ...event, payload, at: event.at.toISOString() });
  if (value === undefined) {
    throw new PuniFeedEventUnreadable({ details: { cursor: event.cursor, problem } });
  }
  return value;
}

function recordsOf(read: PuniFeedRead): PuniFeedRecords {
  return read.outcome === 'events' ? { records: read.events.map(recordOf) } : read;
}

/** Every topic's events after `cursor`, in the order their transactions committed. */
export async function feedRecordsAfter(
  ports: PuniFeedReadingPorts,
  { cursor }: { readonly cursor: number },
): Promise<PuniFeedRecords> {
  return recordsOf(await ports.eventFeed.allEvents({ cursor }));
}

/** The cursor of the last event, after which a reader that holds none starts. */
export function feedHeadCursor(ports: {
  readonly eventFeed: Pick<PuniEventFeed, 'lastCursor'>;
}): Promise<number> {
  return ports.eventFeed.lastCursor();
}

/** The topic's events after `sequence`, for a reader that resumes from it. */
export async function topicRecordsAfter(
  ports: PuniFeedReadingPorts,
  { topic, sequence }: { readonly topic: PuniTopic; readonly sequence: number },
): Promise<PuniFeedRecords> {
  return recordsOf(await ports.eventFeed.topicEvents(topic, { sequence }));
}
