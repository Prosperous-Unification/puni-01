import { type } from 'arktype';
import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';
import type { PuniNamedErrorBody } from './named-error';
import { grantId } from './grant-id';
import { problemOf } from './problem-text';
import { topic } from './topics';

/**
 * Auth's event feed, under its better-auth path: `events` streams every topic's events after a
 * cursor, one feed record per line; `topicEvents` answers a topic's events after a sequence, for a
 * resume. Each is a form POST, since the client proves itself by private_key_jwt in the form.
 */
export const feedPaths = { events: '/events', topicEvents: '/events/topic' } as const;

/** The media type of the stream: one JSON feed record per line; an empty line carries none. */
export const feedStreamType = 'application/x-ndjson';

/** The stream's header naming the cursor it streams after, which `after=head` leaves to auth. */
export const feedAfterHeader = 'puni-feed-after';

/**
 * Auth's route, under its better-auth path, for a client's command that the gateway forwards with
 * the token the socket was admitted by; only the gateway's client, by private_key_jwt, sends it.
 */
export const gatewayCommandPath = '/gateway/commands';

const position = type('string.integer.parse').to('0 <= number.integer <= 9007199254740991');

// The client's own parameters are oauth-provider's to read.
const streamRequest = type({ '+': 'delete', after: type("'head'").or(position) });
const topicRequest = type({ '+': 'delete', topic, after: position });
const commandRequest = type({
  '+': 'delete',
  token: 'string > 0',
  command: "'revoke-delegation'",
  grant: grantId,
});

export type PuniFeedStreamRequest = typeof streamRequest.infer;
export type PuniTopicEventsRequest = typeof topicRequest.infer;
export type PuniGatewayCommandRequest = typeof commandRequest.infer;

function judged<Value>(
  judge: (received: unknown) => Value | InstanceType<typeof type.errors>,
  received: unknown,
): PuniValueOrProblem<Value> {
  const value = judge(received);
  return value instanceof type.errors ? { problem: problemOf(value) } : { value };
}

/** `after`: the cursor of the last event the reader holds, or `head` for the last one auth has. */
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

/** `token`: the access token the socket was admitted by; the rest is the client's command frame. */
export function readGatewayCommandRequest(
  received: unknown,
): PuniValueOrProblem<PuniGatewayCommandRequest> {
  return judged(commandRequest, received);
}

/** Answered with 410 where events after the point asked were pruned, so the reader starts over. */
export const resumeTooOld: PuniNamedErrorBody = {
  error: 'resume-too-old',
  error_description: 'the events after this point are no longer kept: read the current state again',
};
