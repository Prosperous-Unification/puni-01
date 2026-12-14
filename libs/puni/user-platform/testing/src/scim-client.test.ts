import { describe, expect, onTestFinished, test } from 'bun:test';
import { randomUUID } from 'node:crypto';

const token = randomUUID();

/** A SCIM endpoint that records each request, and answers it with the resource or a refusal. */
async function openScim() {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { createScimClient } = await import('./index');
  const asked: { request: string; body: unknown }[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      const { pathname } = new URL(request.url);
      const text = await request.text();
      const isScim = request.headers.get('content-type') === 'application/scim+json';
      if (request.headers.get('authorization') !== `Bearer ${token}`) {
        return Response.json({ status: '401', detail: 'no token' }, { status: 401 });
      }
      if ((text !== '') !== isScim) return new Response(null, { status: 415 });
      asked.push({
        request: `${request.method} ${pathname}`,
        body: text === '' ? undefined : JSON.parse(text),
      });
      if (request.method === 'DELETE') return new Response(null, { status: 204 });
      const status = request.method === 'POST' ? 201 : 200;
      return Response.json({ id: 'made-1' }, { status });
    },
  });
  onTestFinished(() => server.stop(true));
  const open = (bearer: string) =>
    createScimClient({ baseUrl: new URL('/scim/v2', server.url).href, token: bearer });
  return { client: open(token), stranger: open('another'), asked };
}

const patchOf = (...operations: readonly object[]) => ({
  schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'],
  Operations: operations,
});

describe('[p10] the SCIM client', () => {
  test('creates, changes, deactivates and deletes a user', async () => {
    const { client, asked } = await openScim();
    const user = {
      userName: 'ada@people.example',
      externalId: 'directory-1',
      emails: [{ value: 'ada@people.example', primary: true }],
    };
    const created = await client.createUser(user);
    expect(created).toEqual({ status: 201, id: 'made-1', body: { id: 'made-1' } });
    await client.changeUser('made-1', { name: { givenName: 'Ada', familyName: 'One' } });
    await client.deactivateUser('made-1');
    expect(await client.deleteUser('a/b')).toEqual({ status: 204, body: undefined });
    expect(asked).toEqual([
      {
        request: 'POST /scim/v2/Users',
        body: { schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'], active: true, ...user },
      },
      {
        request: 'PATCH /scim/v2/Users/made-1',
        body: patchOf({
          op: 'replace',
          value: { name: { givenName: 'Ada', familyName: 'One' } },
        }),
      },
      {
        request: 'PATCH /scim/v2/Users/made-1',
        body: patchOf({ op: 'replace', path: 'active', value: false }),
      },
      { request: 'DELETE /scim/v2/Users/a%2Fb', body: undefined },
    ]);
  });

  test('creates a group, changes its name and members, and deactivates it by deleting it', async () => {
    const { client, asked } = await openScim();
    await client.createGroup({ displayName: 'admin', members: ['user-1'] });
    await client.changeGroup('made-1', {
      displayName: 'member',
      addedMembers: ['user-2', 'user-3'],
      removedMembers: ['user-1'],
    });
    await client.deleteGroup('made-1');
    expect(asked).toEqual([
      {
        request: 'POST /scim/v2/Groups',
        body: {
          schemas: ['urn:ietf:params:scim:schemas:core:2.0:Group'],
          displayName: 'admin',
          members: [{ value: 'user-1' }],
        },
      },
      {
        request: 'PATCH /scim/v2/Groups/made-1',
        body: patchOf(
          { op: 'replace', path: 'displayName', value: 'member' },
          { op: 'add', path: 'members', value: [{ value: 'user-2' }, { value: 'user-3' }] },
          { op: 'remove', path: 'members[value eq "user-1"]' },
        ),
      },
      { request: 'DELETE /scim/v2/Groups/made-1', body: undefined },
    ]);
  });

  test('gives a refusal as the answer', async () => {
    const { stranger, asked } = await openScim();
    expect(await stranger.deactivateUser('made-1')).toEqual({
      status: 401,
      body: { status: '401', detail: 'no token' },
    });
    expect(asked).toEqual([]);
  });
});
