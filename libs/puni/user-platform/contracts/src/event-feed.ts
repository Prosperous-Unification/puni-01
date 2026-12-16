import { type } from 'arktype';
import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';
import type { PuniNamedErrorBody } from './named-error';
import { problemOf } from './problem-text';
import { topic } from './topics';

/**
 * Auth's event feed, under its better-auth path: `events` streams every topic's events after a
 * cursor, one feed record per line; `topicEvents` answers a topic's events after a sequence, for a
 * resume. Each is a form POST, since the client proves itself by private_key_jwt in the form.
 */
export const feedPaths = { events: '/events', topicEvents: '/events/topic' } as const;

/** The media type of the stream: one JSON feed record per line. */
export const feedStreamType = 'application/x-ndjson';

const position = type('string.integer.parse').to('0 <= number.integer <= 9007199254740991');

// The client's own parameters are oauth-provider's to read.
const streamRequest = type({ '+': 'delete', after: position });
const topicRequest = type({ '+': 'delete', topic, after: position });

export type PuniFeedStreamRequest = typeof streamRequest.infer;
export type PuniTopicEventsRequest = typeof topicRequest.infer;

function judged<Value>(
  judge: (received: unknown) => Value | InstanceType<typeof type.errors>,
  received: unknown,
): PuniValueOrProblem<Value> {
  const value = judge(received);
  return value instanceof type.errors ? { problem: problemOf(value) } : { value };
}

/** `after`: the cursor of the last event the reader holds; 0 for none yet. */
export function readFeedStreamRequest(
  received: unknown,
): PuniValueOrProblem<PuniFeedStreamRequest> {
  return judged(streamRequest, received);
}

/** `after`: the sequence of the topic's last event the reader holds; 0 for none yet. */
export function readTopicEventsRequest(
  received: unknown,
): PuniValueOrProblem<PuniTopicEventsRequest> {
  return judged(topicRequest, received);
}

/** Answered with 410 where events after the point asked were pruned, so the reader starts over. */
export const resumeTooOld: PuniNamedErrorBody = {
  error: 'resume-too-old',
  error_description: 'the events after this point are no longer kept: read the current state again',
};
