import { describe, expect, test } from 'bun:test';
import type { PuniClientFrame, PuniFeedRecord, PuniServerFrame, PuniTopic } from './index';

const members = 'org:org-a/members' as PuniTopic;
const ownDelegations = 'person:person-1/delegations' as PuniTopic;
const at = '2030-01-02T00:00:00.000Z';

const clientFrames: readonly PuniClientFrame[] = [
  { type: 'auth', token: 'token-1' },
  { type: 'auth', token: 'token-1', dpop: 'proof-1' },
  { type: 'subscribe', topic: members },
  { type: 'unsubscribe', topic: members },
  { type: 'resume', points: { [members]: 0, [ownDelegations]: 7 } },
  { type: 'ping' },
  { type: 'command', id: 'command-1', command: 'revoke-delegation', grant: 'grant_child' },
];

const serverFrames: readonly PuniServerFrame[] = [
  { type: 'nonce', nonce: 'nonce-1' },
  { type: 'authenticated', expiresAt: at },
  { type: 'subscribed', topic: members },
  { type: 'unsubscribed', topic: members },
  { type: 'resume-too-old', topic: members },
  {
    type: 'event',
    topic: ownDelegations,
    sequence: 3,
    at,
    kind: 'grant-revoked',
    payload: { grants: ['grant_root', 'grant_child'] },
  },
  {
    type: 'event',
    topic: 'person:person-1/sessions' as PuniTopic,
    sequence: 1,
    at,
    kind: 'session-ended',
    payload: { session: 'session-1' },
  },
  {
    type: 'event',
    topic: members,
    sequence: 1,
    at,
    kind: 'membership-changed',
    payload: { person: 'person-2', role: null },
  },
  {
    type: 'event',
    topic: members,
    sequence: 2,
    at,
    kind: 'linked-state-changed',
    payload: { person: 'person-2' },
  },
  {
    type: 'event',
    topic: 'org:org-a/rollout' as PuniTopic,
    sequence: 1,
    at,
    kind: 'rollout-changed',
    payload: { state: 'available', graceDate: '2030-02-01T00:00:00.000Z' },
  },
  {
    type: 'event',
    topic: 'org:org-a/activity-log' as PuniTopic,
    sequence: 1,
    at,
    kind: 'activity-logged',
    payload: {
      actor: { kind: 'person', id: 'person-1' },
      action: 'member.removed',
      target: 'member:person-2',
      summary: 'removed a member',
    },
  },
  { type: 'resumed', replayed: { [members]: 2 } },
  {
    type: 'presence',
    topic: 'org:org-a/presence' as PuniTopic,
    connections: [
      { connection: 'connection-1', person: 'person-1' },
      { connection: 'connection-2', person: 'person-1' },
    ],
  },
  { type: 'command-done', id: 'command-1' },
  {
    type: 'command-refused',
    id: 'command-1',
    error: 'not-permitted',
    error_description: 'the delegation is not yours to revoke',
  },
  { type: 'refused', error: 'topic-forbidden', error_description: 'not yours', topic: members },
  { type: 'pong' },
];

const record: PuniFeedRecord = {
  topic: members,
  sequence: 4,
  cursor: 19,
  at,
  kind: 'membership-changed',
  payload: { person: 'person-2', role: 'admin' },
};

describe('[p20] the WebSocket frames', () => {
  test.each(clientFrames.map((frame) => [frame.type, frame] as const))(
    'a client %s frame round-trips through its text',
    async (_type, frame) => {
      // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
      const { frameText, readClientFrame } = await import('./index');
      expect(readClientFrame(frameText(frame))).toEqual({ value: frame });
    },
  );

  test.each(serverFrames.map((frame, index) => [`${frame.type} ${String(index)}`, frame] as const))(
    'a server %s frame round-trips through its text',
    async (_type, frame) => {
      // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
      const { frameText, readServerFrame } = await import('./index');
      expect(readServerFrame(frameText(frame))).toEqual({ value: frame });
    },
  );

  test.each([
    ['text that is no JSON', '{"type":', 'one JSON object'],
    ['an unknown type', '{"type":"shout"}', 'type must be'],
    ['an auth frame without its token', '{"type":"auth"}', 'token must be'],
    [
      'a subscription to no topic',
      '{"type":"subscribe","topic":"org:org-a"}',
      'topic must be a topic',
    ],
    [
      'a subscription to an unknown stream',
      '{"type":"subscribe","topic":"org:org-a/secrets"}',
      'topic must be a topic',
    ],
    ['resume points as a list', '{"type":"resume","points":[1]}', 'sequences by topic'],
    ['a resume point that is negative', `{"type":"resume","points":{"${members}":-1}}`, 'points.'],
    [
      'a resume point of no topic',
      '{"type":"resume","points":{"org:org-a":1}}',
      'sequences by topic',
    ],
    [
      'a command on no grant',
      '{"type":"command","id":"c","command":"revoke-delegation","grant":"g"}',
      'grant must be a grant id',
    ],
    [
      'an unknown command',
      '{"type":"command","id":"c","command":"delete-all","grant":"grant_a"}',
      'command must be',
    ],
  ])('a client frame of %s is refused by name', async (_name, text, problem) => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const contracts = await import('./index');
    const { invalidFrameRefusalOf, readClientFrame, readServerFrame, frameText } = contracts;
    const read = readClientFrame(text);
    expect(read.value).toBeUndefined();
    expect(read.problem).toContain(problem);
    const refusal = invalidFrameRefusalOf(read.problem ?? '');
    expect(refusal).toMatchObject({ type: 'refused', error: 'invalid-frame' });
    expect(readServerFrame(frameText(refusal))).toEqual({ value: refusal });
  });

  test('drops what a client frame carries beyond its fields', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readClientFrame } = await import('./index');
    expect(readClientFrame('{"type":"ping","extra":1}')).toEqual({ value: { type: 'ping' } });
  });

  test.each([
    [
      'an event on a topic its kind is not of',
      { ...serverFrames[7], topic: ownDelegations },
      'kind must be an event of person/delegations',
    ],
    [
      'an event without its sequence',
      { ...serverFrames[7], sequence: undefined },
      'sequence must be',
    ],
    [
      'a revocation of no grant',
      { ...serverFrames[5], payload: { grants: [] } },
      'payload.grants must be',
    ],
    [
      'a refusal of a name the gateway does not use',
      { type: 'refused', error: 'oops', error_description: 'x' },
      'error must be',
    ],
    [
      'presence without its connections',
      { type: 'presence', topic: 'org:org-a/presence' },
      'connections must be',
    ],
  ])('a server frame of %s is refused by name', async (_name, frame, problem) => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readServerFrame } = await import('./index');
    const read = readServerFrame(JSON.stringify(frame));
    expect(read.value).toBeUndefined();
    expect(read.problem).toContain(problem);
  });
});

describe('[p20] the close codes', () => {
  test('each is named, and a code the gateway does not use is refused', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { closeCodes, closeNameOf } = await import('./index');
    for (const [name, code] of Object.entries(closeCodes)) {
      expect(code).toBeGreaterThanOrEqual(4000);
      expect(code).toBeLessThan(5000);
      expect<string | undefined>(closeNameOf(code).value).toBe(name);
    }
    expect(closeNameOf(1000).problem).toContain('4010 grant-revoked');
  });
});

describe('[p20] the topics', () => {
  test('are built per organization and per person, and read back into their parts', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const contracts = await import('./index');
    const { organizationStreamPermissions, organizationTopicOf, personTopicOf, topicPartsOf } =
      contracts;
    expect(organizationTopicOf('org-a', 'members')).toEqual({ value: members });
    expect(personTopicOf('person-1', 'delegations')).toEqual({ value: ownDelegations });
    expect(topicPartsOf(members).value).toEqual({
      topic: members,
      scope: 'organization',
      organization: 'org-a',
      stream: 'members',
    });
    expect(topicPartsOf(ownDelegations).value).toEqual({
      topic: ownDelegations,
      scope: 'person',
      person: 'person-1',
      stream: 'delegations',
    });
    expect(organizationStreamPermissions['activity-log']).toBe('activity-log.read');
  });

  test.each([
    ['an id that would break out of its part', () => 'org:a/b/members'],
    ['a person stream on an organization', () => 'org:org-a/sessions'],
    ['an organization stream on a person', () => 'person:person-1/rollout'],
  ])('refuse %s, saying how one is written', async (_name, text) => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { organizationTopicOf, topicPartsOf } = await import('./index');
    expect(topicPartsOf(text()).problem).toContain('is no topic; write org:<id>/');
    expect(organizationTopicOf('a/b', 'members').problem).toContain('is no topic');
  });
});

describe('[p20] the feed records', () => {
  test('round-trip through JSON with their cursor', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readFeedRecord } = await import('./index');
    expect(readFeedRecord(JSON.parse(JSON.stringify(record)))).toEqual({ value: record });
  });

  test.each([
    ['no cursor', { ...record, cursor: undefined }, 'cursor must be'],
    [
      'a presence topic, which no event is of',
      { ...record, topic: 'org:org-a/presence' },
      'kind must be an event of organization/presence',
    ],
    ['an unknown kind', { ...record, kind: 'member-renamed' }, 'kind must be'],
    [
      'a role no organization has',
      { ...record, payload: { person: 'p', role: 'root' } },
      'payload.role must be',
    ],
  ])('refuse one with %s', async (_name, received, problem) => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readFeedRecord } = await import('./index');
    const read = readFeedRecord(JSON.parse(JSON.stringify(received)));
    expect(read.value).toBeUndefined();
    expect(read.problem).toContain(problem);
  });
});
