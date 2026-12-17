import { type } from 'arktype';
import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';
import type { PuniPermission } from '@puni-monorepo/user-platform-domain';
import { grantId } from './grant-id';
import { problemOf } from './problem-text';

/** Each opened by the permission of the HTTP read it follows; a person's own topics by no permission. */
export const organizationStreamPermissions = {
  'activity-log': 'activity-log.read',
  members: 'member.read',
  rollout: 'sso.manage',
  delegations: 'delegation.read',
  presence: 'member.read',
} as const satisfies Readonly<Record<string, PuniPermission>>;

const personStreams = ['delegations', 'sessions'] as const;

export type PuniOrganizationStream = keyof typeof organizationStreamPermissions;
export type PuniPersonStream = (typeof personStreams)[number];

/** `org:<id>/<stream>` or `person:<id>/<stream>`. */
export type PuniTopic = string & { readonly puniTopic: true };

export type PuniTopicParts =
  | {
      readonly topic: PuniTopic;
      readonly scope: 'organization';
      readonly organization: string;
      readonly stream: PuniOrganizationStream;
    }
  | {
      readonly topic: PuniTopic;
      readonly scope: 'person';
      readonly person: string;
      readonly stream: PuniPersonStream;
    };

const topicPattern = /^(org|person):([A-Za-z0-9][\w.-]*)\/([a-z][a-z-]*)$/u;

function isOrganizationStream(stream: string): stream is PuniOrganizationStream {
  return Object.hasOwn(organizationStreamPermissions, stream);
}

function isPersonStream(stream: string): stream is PuniPersonStream {
  return personStreams.some((known) => known === stream);
}

function isTopic(text: string): text is PuniTopic {
  const [, scope, , stream = ''] = topicPattern.exec(text) ?? [];
  return scope === 'org'
    ? isOrganizationStream(stream)
    : scope === 'person' && isPersonStream(stream);
}

export function topicPartsOf(text: string): PuniValueOrProblem<PuniTopicParts> {
  if (isTopic(text)) {
    const [, scope, id = '', stream = ''] = topicPattern.exec(text) ?? [];
    if (scope === 'org' && isOrganizationStream(stream))
      return { value: { topic: text, scope: 'organization', organization: id, stream } };
    if (isPersonStream(stream))
      return { value: { topic: text, scope: 'person', person: id, stream } };
  }
  const organizationStreams = Object.keys(organizationStreamPermissions).join(', ');
  return {
    problem: `${JSON.stringify(text)} is no topic; write org:<id>/ and one of ${organizationStreams}, or person:<id>/ and one of ${personStreams.join(', ')}`,
  };
}

export function organizationTopicOf(
  organization: string,
  stream: PuniOrganizationStream,
): PuniValueOrProblem<PuniTopic> {
  const { value, problem } = topicPartsOf(`org:${organization}/${stream}`);
  return value === undefined ? { problem } : { value: value.topic };
}

export function personTopicOf(
  person: string,
  stream: PuniPersonStream,
): PuniValueOrProblem<PuniTopic> {
  const { value, problem } = topicPartsOf(`person:${person}/${stream}`);
  return value === undefined ? { problem } : { value: value.topic };
}

export const topic = type('string').narrow(
  (text, context): text is PuniTopic =>
    topicPartsOf(text).value !== undefined || context.mustBe('a topic'),
);

const someone = 'string > 0';

const feedEventBody = type({
  kind: "'grant-revoked'",
  // The grant and each descendant revoked with it, whose sockets close.
  payload: { grants: grantId.array().atLeastLength(1) },
})
  .or({ kind: "'session-ended'", payload: { session: someone } })
  // `role` null: the person left.
  .or({
    kind: "'membership-changed'",
    payload: { person: someone, role: "'owner' | 'admin' | 'member' | null" },
  })
  .or({ kind: "'linked-state-changed'", payload: { person: someone } })
  .or({
    kind: "'rollout-changed'",
    payload: { state: "'off' | 'available' | 'enforced'", 'graceDate?': 'string.date.iso' },
  })
  .or({
    kind: "'activity-logged'",
    payload: {
      actor: type({ kind: "'person' | 'scim-connection'", id: someone }).or({ kind: "'system'" }),
      action: someone,
      target: someone,
      summary: someone,
    },
  });

type PuniFeedEventBody = typeof feedEventBody.infer;

/** An event an organization's change appends to one of its topics. */
export type PuniOrganizationEventBody = Extract<
  PuniFeedEventBody,
  {
    readonly kind:
      'membership-changed' | 'linked-state-changed' | 'rollout-changed' | 'activity-logged';
  }
>;

const organizationStreamOfKind: Readonly<
  Record<PuniOrganizationEventBody['kind'], PuniOrganizationStream>
> = {
  'membership-changed': 'members',
  'linked-state-changed': 'members',
  'rollout-changed': 'rollout',
  'activity-logged': 'activity-log',
};

/** `body` on the organization's topic of its kind, ready to append. */
export function organizationEventOf(
  organization: string,
  body: PuniOrganizationEventBody,
): PuniValueOrProblem<PuniOrganizationEventBody & { readonly topic: PuniTopic }> {
  const { value: topic, problem } = organizationTopicOf(
    organization,
    organizationStreamOfKind[body.kind],
  );
  return topic === undefined ? { problem } : { value: { topic, ...body } };
}

const streamsOfKind: Readonly<Record<PuniFeedEventBody['kind'], readonly string[]>> = {
  'grant-revoked': ['organization/delegations', 'person/delegations'],
  'session-ended': ['person/sessions'],
  'membership-changed': ['organization/members'],
  'linked-state-changed': ['organization/members'],
  'rollout-changed': ['organization/rollout'],
  'activity-logged': ['organization/activity-log'],
};

/** An event as it reaches a socket: per topic, so without the cursor over all topics. */
export const topicEvent = type({ topic, sequence: 'number.integer > 0', at: 'string.date.iso' })
  .and(feedEventBody)
  .narrow((event, context) => {
    const parts = topicPartsOf(event.topic).value;
    const place = parts === undefined ? '' : `${parts.scope}/${parts.stream}`;
    return (
      streamsOfKind[event.kind].includes(place) ||
      context.reject({ path: ['kind'], expected: `an event of ${place || 'its topic'}` })
    );
  });

const feedRecord = topicEvent.and({ cursor: 'number.integer > 0' });

/** One event of auth's feed, as its streaming route serves it to the gateway. */
export type PuniFeedRecord = typeof feedRecord.infer;

export function readFeedRecord(received: unknown): PuniValueOrProblem<PuniFeedRecord> {
  const record = feedRecord(received);
  return record instanceof type.errors ? { problem: problemOf(record) } : { value: record };
}
