import { expect, test } from 'bun:test';
import type { PuniGrant } from '@puni-monorepo/user-platform-domain';
import { describeOnEachDialect } from '@puni-monorepo/user-platform-testing';

async function openFlow(dialect: 'sqlite' | 'postgres') {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const { openIntrospectionFlow } = await import('./introspection-flow.test-host');
  return openIntrospectionFlow(dialect);
}

type Flow = Awaited<ReturnType<typeof openFlow>>;

/** A delegation of Ada's and a child of it, narrower, each with a token from a code of its own. */
async function addChain(flow: Flow) {
  const root = await flow.addDelegation({ scopes: ['mcp:read', 'mcp:write'] });
  const child = await flow.addDelegation({
    parent: root.id,
    depth: 1,
    scopes: ['mcp:read'],
    targets: [`org:${flow.organization.id}/mcp:notes/tool:search` as PuniGrant['targets'][number]],
  });
  return { root, child, rootTokens: await flow.issue(root), childTokens: await flow.issue(child) };
}

const inactive = { status: 200, body: { active: false } };

describeOnEachDialect("auth's introspection endpoint", (dialect) => {
  test("[p10] answers the client of the token's audience, proved by private_key_jwt, with the grant's state, chain, version, family and effective set", async () => {
    const flow = await openFlow(dialect);
    const { root, child, rootTokens, childTokens } = await addChain(flow);
    const answer = await flow.introspect(childTokens.access);
    expect(answer).toEqual({
      status: 200,
      cacheControl: 'no-store',
      body: {
        active: true,
        sub: child.agent,
        sub_profile: 'ai_agent',
        grant: {
          id: child.id,
          kind: 'delegation',
          state: 'active',
          person: flow.ada.id,
          organization: flow.organization.id,
          chain: [root.id],
          version: 1,
          expiresAt: child.expiresAt.toISOString(),
        },
        family: { state: 'active' },
        effective: {
          permissions: ['mcp-tool.read'],
          targets: [`org:${flow.organization.id}/mcp:notes/tool:search`],
        },
      },
    });
    expect((await flow.introspect(rootTokens.access)).body).toMatchObject({
      active: true,
      grant: { id: root.id, chain: [] },
      effective: { permissions: ['mcp-tool.read', 'mcp-tool.write'] },
    });
    expect(await flow.introspect('not-a-token')).toMatchObject(inactive);
  });

  test("[p10] refuses a client that is not the token's audience's, one that proves itself by a secret, and one that names none", async () => {
    const flow = await openFlow(dialect);
    const { childTokens } = await addChain(flow);
    const stranger = await flow.addKeyClient('notes-server');
    expect(await flow.introspect(childTokens.access, { as: stranger })).toMatchObject({
      status: 403,
      body: {
        error: 'access_denied',
        error_description: `the token is for ${flow.resource}, and only its client introspects it, not notes-server`,
      },
    });
    const secretClient = await flow.registerClient('client_secret_post');
    const bySecret = await flow.introspect(childTokens.access, {
      fields: {
        client_id: secretClient.client_id,
        client_secret: secretClient.client_secret ?? '',
      },
    });
    expect(bySecret).toMatchObject({
      status: 401,
      body: {
        error: 'invalid_client',
        error_description:
          'introspection takes private_key_jwt, not client_secret_post client authentication',
      },
    });
    const unnamed = await flow.introspect(childTokens.access, { fields: {} });
    expect(unnamed).toMatchObject({ status: 400, body: { error: 'invalid_request' } });
  });

  const endings = [
    ['a role change that takes a permission from Ada', 'change-role'],
    ["Ada's removal from the organization", 'remove'],
    ["the organization's deletion", 'delete-organization'],
  ] as const;

  test.each(endings)(
    '[p10] after %s, every delegation she made answers inactive',
    async (_name, ending) => {
      const flow = await openFlow(dialect);
      const { rootTokens, childTokens } = await addChain(flow);
      const tokens = [rootTokens.access, childTokens.access];
      const permissionsOf = async () =>
        Promise.all(tokens.map(async (token) => (await flow.introspect(token)).body['effective']));
      expect(await permissionsOf()).toEqual([
        expect.objectContaining({ permissions: ['mcp-tool.read', 'mcp-tool.write'] }),
        expect.objectContaining({ permissions: ['mcp-tool.read'] }),
      ]);
      const { owner } = flow.members.fixtures.automatic;
      const byOwner = await flow.members.signInAndSelect(owner);
      const done =
        ending === 'change-role'
          ? await flow.members.changeRole(byOwner, flow.ada, 'member')
          : ending === 'remove'
            ? await flow.members.remove(byOwner, flow.ada)
            : await flow.members.deleteOrganization(byOwner);
      expect(done.status).toBeLessThan(300);
      for (const token of tokens) expect(await flow.introspect(token)).toMatchObject(inactive);
    },
  );

  test('[p10] decides an action asked with the token, and refuses one the delegation does not cover though Ada may take it, naming the permission or the target', async () => {
    const flow = await openFlow(dialect);
    const { root, child, childTokens } = await addChain(flow);
    const search = `org:${flow.organization.id}/mcp:notes/tool:search`;
    const decisionOf = async (permission: string, target: string) => {
      const answer = await flow.introspect(childTokens.access, { action: { permission, target } });
      expect(answer).toMatchObject({ status: 200, body: { active: true } });
      return answer.body['decision'];
    };
    expect(await decisionOf('mcp-tool.write', search)).toEqual({
      outcome: 'refused',
      reason: 'the grant lacks the permission mcp-tool.write',
    });
    const remove = `org:${flow.organization.id}/mcp:notes/tool:delete`;
    expect(await decisionOf('mcp-tool.read', remove)).toEqual({
      outcome: 'refused',
      reason: `the grant does not cover the target ${remove}`,
    });
    expect(await decisionOf('mcp-tool.read', search)).toEqual({
      outcome: 'allowed',
      via: [child.id, root.id],
    });
    const halfAsked = await flow.introspect(childTokens.access, {
      action: { permission: 'mcp-tool.read' },
    });
    expect(halfAsked).toMatchObject({ status: 400, body: { error: 'invalid_request' } });
  });

  test('[p10] a token whose refresh family a replay revoked answers inactive', async () => {
    const flow = await openFlow(dialect);
    const grant = await flow.addDelegation();
    const { access, refresh } = await flow.issue(grant);
    expect((await flow.introspect(access)).body).toMatchObject({ family: { state: 'active' } });
    expect((await flow.rotate(refresh)).status).toBe(200);
    expect((await flow.rotate(refresh)).status).toBe(400);
    expect(await flow.introspect(access)).toMatchObject(inactive);
  });

  test('[p10] a bearer token is judged by its own refresh family, so a replay of one family leaves its sibling on the grant active', async () => {
    const flow = await openFlow(dialect);
    const grant = await flow.addDelegation();
    const first = await flow.issue(grant);
    const second = await flow.issue(grant);
    expect((await flow.rotate(first.refresh)).status).toBe(200);
    expect((await flow.rotate(first.refresh)).status).toBe(400);
    expect(await flow.introspect(first.access)).toMatchObject(inactive);
    const renewed = await flow.rotate(second.refresh);
    expect(renewed.status).toBe(200);
    const { access_token: access } = (await renewed.json()) as Record<string, string>;
    for (const token of [second.access, access ?? '']) {
      expect((await flow.introspect(token)).body).toMatchObject({
        active: true,
        family: { state: 'active' },
      });
    }
  });
});
