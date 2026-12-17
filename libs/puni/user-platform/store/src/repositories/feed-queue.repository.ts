import { AsyncLocalStorage } from 'node:async_hooks';
import {
  organizationEventOf,
  type PuniOrganizationEventBody,
} from '@puni-monorepo/user-platform-contracts';
import type {
  PuniEventFeed,
  PuniFeedEvents,
  PuniNewFeedEvent,
  PuniTransactionRunner,
} from '@puni-monorepo/user-platform-ports';
import { PuniFeedTopicUnnamed } from '../failures';

type PuniAppend = () => Promise<unknown>;

/** The appends queued in the call's transaction, or in the nested run of one it is in. */
const queued = new AsyncLocalStorage<PuniAppend[]>();

/** Runs `work` with a queue of its own, and answers what it queued once it succeeds. */
export async function collectAppends<T>(
  work: () => Promise<T>,
): Promise<{ readonly value: T; readonly appends: readonly PuniAppend[] }> {
  const appends: PuniAppend[] = [];
  const value = await queued.run(appends, work);
  return { value, appends };
}

/** Each in the order queued, one after another, as one transaction takes the feed's lock once. */
export async function runAppends(appends: readonly PuniAppend[]): Promise<void> {
  for (const append of appends) await append();
}

/**
 * Runs a nested run's `work`: what it queues joins the run around it where it succeeds, and is
 * appended at its end where no run around it queues, as in a transaction the store began itself.
 */
export async function nestAppends<T>(work: () => Promise<T>): Promise<T> {
  const around = queued.getStore();
  const { value, appends } = await collectAppends(work);
  if (around === undefined) await runAppends(appends);
  else around.push(...appends);
  return value;
}

/**
 * Where no transaction queues, the event is appended at once; after a write outside any
 * transaction, which commits by itself, in a transaction of its own.
 */
export function createFeedEvents({
  eventFeed,
  transactionRunner,
  storeTransactions,
}: {
  readonly eventFeed: Pick<PuniEventFeed, 'append'>;
  readonly transactionRunner: PuniTransactionRunner;
  readonly storeTransactions: { runningTransaction(): unknown };
}): PuniFeedEvents {
  return {
    async queue(event: PuniNewFeedEvent) {
      const append = () => eventFeed.append(event);
      const appends = queued.getStore();
      if (appends !== undefined) appends.push(append);
      else if (storeTransactions.runningTransaction() === undefined)
        await transactionRunner.run(append);
      else await append();
    },
  };
}

/** Queues `body` on the organization's topic of its kind. */
export function queueOrganizationEvent(
  feedEvents: PuniFeedEvents,
  organization: string,
  body: PuniOrganizationEventBody,
): Promise<void> {
  const { value: event, problem } = organizationEventOf(organization, body);
  if (event === undefined) throw new PuniFeedTopicUnnamed({ details: { organization, problem } });
  return feedEvents.queue(event);
}
