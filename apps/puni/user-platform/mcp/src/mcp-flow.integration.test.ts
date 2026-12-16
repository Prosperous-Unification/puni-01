import { expect, test } from 'bun:test';
import assert from 'node:assert/strict';
import type { PuniTestMcpFlow } from './mcp-flow.test-host';

/** Long enough for both dialects, each with its own auth, mcp process and store. */
const bothDialectsMs = 180_000;

type PuniOpenFlow = (dialect: 'sqlite' | 'postgres') => Promise<PuniTestMcpFlow>;

/** Runs `work` once for each dialect over a flow of its own, which it closes. */
async function runFlows(work: (flow: PuniTestMcpFlow) => Promise<void>): Promise<void> {
  // eslint-disable-next-line no-restricted-syntax -- a leaf test fails, not breaks, before its module exists
  const host = await import('./mcp-flow.test-host');
  const openMcpFlow: PuniOpenFlow = host.openMcpFlow;
  await host.runOnEachDialect(async (dialect) => {
    const flow = await openMcpFlow(dialect);
    try {
      await work(flow);
    } finally {
      await flow.close();
    }
  });
}

/** The JSON a tool answered with in its one text. */
function answerOf(called: unknown): unknown {
  const [first] = (called as { readonly content: readonly { readonly text: string }[] }).content;
  return JSON.parse(first?.text ?? 'null');
}

const sleep = (milliseconds: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });

test(
  '[p10] the real MCP client authorizes, picks an organization, calls a tool its scope opens, and is refused within 2 s of a revocation',
  async () => {
    await runFlows(async (flow) => {
      expect((await flow.readConsentOptions()).organizations.map(({ id }) => id).sort()).toEqual([
        'org-a',
        'org-b',
      ]);
      const authorized = await flow.authorize(flow.mcpResource, 'org-b', {
        new_agent_name: 'Notes',
        targets: 'org:org-b/mcp:demo',
      });
      // It found auth by the resource's RFC 9728 document, which the first refusal names.
      const scheme = 'Bearer';
      const metadataAddress = `${new URL(flow.mcpResource).origin}/.well-known/oauth-protected-resource/mcp`;
      expect(authorized.firstAnswers[0]).toEqual({
        status: 401,
        challenge: `${scheme} resource_metadata="${metadataAddress}"`,
      });
      expect(authorized.authorizationUrl.origin).toBe(flow.authUrl);
      expect(authorized.authorizationUrl.searchParams.get('resource')).toBe(flow.mcpResource);
      expect(authorized.consentPage.pathname).toBe('/consent');

      const { client, seen } = await flow.connect(flow.mcpResource, {
        authProvider: authorized.provider,
      });
      const { tools } = await client.listTools();
      expect(tools.map(({ name }) => name).sort()).toEqual(['add-note', 'whoami']);
      expect(answerOf(await client.callTool({ name: 'whoami' }))).toEqual({
        sub: expect.stringMatching(/./u) as string,
        subProfile: 'ai_agent',
        person: flow.ada.person.id,
        organization: 'org-b',
      });
      expect(
        answerOf(await client.callTool({ name: 'add-note', arguments: { text: 'buy tea' } })),
      ).toEqual({ organization: 'org-b', notes: 1 });

      const token = authorized.accessToken();
      await flow.removeAda('org-b');
      const removedAt = Date.now();
      // The verifier asks auth again once its cache of at most 2 s has passed.
      await sleep(2050);
      await assert.rejects(client.callTool({ name: 'whoami' }));
      expect(Date.now() - removedAt).toBeLessThan(4000);
      expect(seen.at(-1)?.status).toBe(401);
      expect(seen.find(({ status }) => status === 401)?.challenge).toContain(
        'error="invalid_token"',
      );
      const direct = await fetch(flow.mcpResource, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      expect(direct.status).toBe(401);
      expect(await direct.json()).toMatchObject({ error: 'invalid_token' });
    });
  },
  bothDialectsMs,
);

test(
  '[p10] a resource off the bearer-MCP list refuses the real client its bearer agent token, and takes a DPoP-bound one with its proof',
  async () => {
    await runFlows(async (flow) => {
      const authorized = await flow.authorize(flow.dpopResource, 'org-a', {
        new_agent_name: 'Notes',
        targets: 'org:org-a/mcp:demo',
      });
      expect(authorized.firstAnswers[0]?.challenge).toStartWith('DPoP resource_metadata=');
      await assert.rejects(flow.connect(flow.dpopResource, { authProvider: authorized.provider }));
      const bearer = await fetch(flow.dpopResource, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${authorized.accessToken()}`,
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
        },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      expect(bearer.status).toBe(401);
      expect(bearer.headers.get('www-authenticate')).toStartWith('DPoP ');
      expect(await bearer.json()).toEqual({
        error: 'invalid_token',
        error_description: `${flow.dpopResource} takes no agent token bound to no key`,
      });

      const device = await flow.delegateToDevice(flow.dpopResource);
      const { client } = await flow.connect(flow.dpopResource, { fetch: device.sendWithProof });
      expect(answerOf(await client.callTool({ name: 'whoami' }))).toMatchObject({
        subProfile: 'ai_agent',
        person: flow.ada.person.id,
        organization: 'org-a',
      });
      const asBearer = await fetch(flow.dpopResource, {
        method: 'POST',
        headers: { authorization: `Bearer ${device.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
      });
      expect(asBearer.status).toBe(401);
      expect(await asBearer.json()).toMatchObject({
        error_description: 'a token bound to a key is presented as Bearer',
      });
    });
  },
  bothDialectsMs,
);
