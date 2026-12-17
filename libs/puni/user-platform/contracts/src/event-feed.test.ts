import { describe, expect, test } from 'bun:test';
import type { PuniOrganizationEventBody } from './index';

const bodies: readonly PuniOrganizationEventBody[] = [
  { kind: 'membership-changed', payload: { person: 'ada', role: 'admin' } },
  { kind: 'membership-changed', payload: { person: 'ada', role: null } },
  { kind: 'linked-state-changed', payload: { person: 'ada' } },
  {
    kind: 'rollout-changed',
    payload: { state: 'available', graceDate: '2030-01-02T00:00:00.000Z' },
  },
  {
    kind: 'activity-logged',
    payload: { actor: { kind: 'system' }, action: 'a.b', target: 'member:ada', summary: 's' },
  },
];

describe("[p10] auth's event feed contracts", () => {
  test.each(bodies.map((body) => [body.kind, body] as const))(
    'puts %s on the topic of its kind, as a record the gateway reads',
    async (_kind, body) => {
      // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
      const { organizationEventOf, readFeedRecord } = await import('./index');
      const { value: event } = organizationEventOf('org-a', body);
      const record = { ...event, sequence: 1, cursor: 1, at: '2030-01-02T00:00:00.000Z' };
      const read: unknown = readFeedRecord(record);
      expect(read).toEqual({ value: record });
    },
  );

  test('names no topic for an organization id a topic cannot carry', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { organizationEventOf } = await import('./index');
    const body = { kind: 'linked-state-changed', payload: { person: 'ada' } } as const;
    expect(organizationEventOf('a/b', body).problem).toContain('is no topic');
  });

  test('reads a stream from a cursor and a topic from a sequence, and refuses what is neither', async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readFeedStreamRequest, readTopicEventsRequest } = await import('./index');
    const assertion = { client_assertion: 'jwt', client_assertion_type: 'type' };
    expect(readFeedStreamRequest({ after: '12', ...assertion })).toEqual({ value: { after: 12 } });
    const fromHead: unknown = readFeedStreamRequest({ after: 'head', ...assertion });
    expect(fromHead).toEqual({ value: { after: 'head' } });
    const topic = 'org:org-a/rollout';
    const read: unknown = readTopicEventsRequest({ topic, after: '0', ...assertion });
    expect(read).toEqual({ value: { topic, after: 0 } });
    expect(readFeedStreamRequest({ after: '-1' }).problem).toContain('after');
    expect(readFeedStreamRequest({}).problem).toContain('after');
    expect(readTopicEventsRequest({ topic: 'org:org-a/secrets', after: '1' }).problem).toContain(
      'topic',
    );
  });

  test("reads a command the gateway forwards with the socket's token, and refuses another", async () => {
    // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
    const { readGatewayCommandRequest } = await import('./index');
    const assertion = { client_assertion: 'jwt', client_assertion_type: 'type' };
    const asked = { token: 'eyJ.a.b', command: 'revoke-delegation', grant: 'grant_agent_notes' };
    const read: unknown = readGatewayCommandRequest({ ...asked, ...assertion });
    expect(read).toEqual({ value: asked });
    expect(readGatewayCommandRequest({ ...asked, command: 'delete-org' }).problem).toContain(
      'command',
    );
    expect(readGatewayCommandRequest({ ...asked, token: '' }).problem).toContain('token');
  });
});
