export interface PuniNewFeedEvent {
  readonly topic: string;
  readonly kind: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

export interface PuniFeedEvent extends PuniNewFeedEvent {
  /** Counts the events of the topic, from 1 and without a gap. */
  readonly sequence: number;
  /** Orders the events of every topic. */
  readonly cursor: number;
  readonly at: Date;
}

/** `resume-too-old`: events after the given point were pruned, so the reader starts over. */
export type PuniFeedRead =
  | { readonly outcome: 'events'; readonly events: readonly PuniFeedEvent[] }
  | { readonly outcome: 'resume-too-old' };

export interface PuniEventFeed {
  /** Returns the event's sequence; the event is gone if the running transaction rolls back. */
  append(event: PuniNewFeedEvent): Promise<number>;
  topicEvents(topic: string, after: { readonly sequence: number }): Promise<PuniFeedRead>;
  allEvents(after: { readonly cursor: number }): Promise<PuniFeedRead>;
  /** The cursor of the last event appended, which a prune keeps; 0 before the first. */
  lastCursor(): Promise<number>;
  prune(before: Date): Promise<void>;
}

/**
 * Appends each event as the last write of the outermost transaction it is queued in, after every
 * lock that transaction takes; an event queued in a nested run that rolls back is dropped with it.
 * One queued outside a transaction is appended in one of its own.
 */
export interface PuniFeedEvents {
  queue(event: PuniNewFeedEvent): Promise<void>;
}
