import { afterEach, describe, expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { PuniWbsRequestFailed } from './failures';
import { createWbsPlans } from './wbs-plans.repository';

const servers: { stop(force?: boolean): unknown }[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true);
});

const key = 'wbs_mk_0b5c7a1e-0000-4000-8000-000000000001.secret';

/**
 * A stand-in mcp-01 on loopback: its token endpoint issues `token-1` for `key` by HTTP Basic, and
 * its MCP endpoint answers each tool call with `answer`, as mcp-01 writes text answers. It
 * records every token request form and every tool call with the bearer it came with.
 */
function serveMcp(answer: (name: string, input: unknown) => { text: string; isError?: boolean }) {
  const forms: string[] = [];
  const calls: { name: string; input: unknown; bearer: string | null }[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: async (request) => {
      const url = new URL(request.url);
      if (url.pathname === '/mcp/oauth/token') {
        forms.push(await request.text());
        const basic = `Basic ${btoa(`0b5c7a1e-0000-4000-8000-000000000001:${key}`)}`;
        return request.headers.get('authorization') === basic
          ? Response.json({ access_token: 'token-1', token_type: 'Bearer' })
          : Response.json({ error: 'invalid_client' }, { status: 401 });
      }
      const bearer = request.headers.get('authorization');
      const { server: mcp } = new McpServer(
        { name: 'mcp-01', version: '1' },
        { capabilities: { tools: {} } },
      );
      mcp.setRequestHandler(ListToolsRequestSchema, () => ({ tools: [] }));
      mcp.setRequestHandler(CallToolRequestSchema, (call) => {
        calls.push({ name: call.params.name, input: call.params.arguments, bearer });
        const { text, isError } = answer(call.params.name, call.params.arguments);
        return { content: [{ type: 'text', text }], ...(isError === true ? { isError } : {}) };
      });
      // Stateless: no session id generator, one transport per request.
      const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
      await mcp.connect(transport);
      return transport.handleRequest(request);
    },
  });
  servers.push(server);
  return { forms, calls, mcpUrl: `http://127.0.0.1:${String(server.port)}/mcp/` };
}

describe('[p20] the WBS plans through its MCP endpoint', () => {
  test('trades the key for a token, then reads steps and posts a batch as tools', async () => {
    const { forms, calls, mcpUrl } = serveMcp((name) =>
      name === 'getApiWorkPackagesByIdWork-items'
        ? {
            text: JSON.stringify({
              steps: [
                { id: 's1', code: 'dev' },
                { id: 's2', code: null },
              ],
            }),
          }
        : { text: JSON.stringify({ results: [] }) },
    );
    const plans = createWbsPlans();
    const server = { mcpUrl, apiKey: key };
    const command = {
      kind: 'setStepBlocked',
      workItemId: 'w',
      stepId: 's1',
      isBlocked: true,
    } as const;

    const steps = await plans.readSteps(server, 'wp-1');
    await plans.applyCommands(server, 'wp-1', [command]);

    expect(steps).toEqual([
      { id: 's1', code: 'dev' },
      { id: 's2', code: null },
    ]);
    const resource = mcpUrl.replace(/\/$/u, '');
    expect(forms.map((form) => Object.fromEntries(new URLSearchParams(form)))).toEqual([
      { resource, grant_type: 'client_credentials' },
      { resource, grant_type: 'client_credentials' },
    ]);
    expect(calls).toEqual([
      { name: 'getApiWorkPackagesByIdWork-items', input: { id: 'wp-1' }, bearer: 'Bearer token-1' },
      {
        name: 'postApiWorkPackagesByIdCommands',
        input: { id: 'wp-1', commands: [command] },
        bearer: 'Bearer token-1',
      },
    ]);
  });

  test('a refusal names its status and error, a refused key the token endpoint, and http off loopback is refused', async () => {
    const { mcpUrl } = serveMcp((name) => ({
      text: `${name} was refused: HTTP 409 Conflict from POST /api/work-packages/wp/commands.\n{"error":"attempt_running"}`,
      isError: true,
    }));
    const plans = createWbsPlans();

    await rejects(
      plans.applyCommands({ mcpUrl, apiKey: key }, 'wp', []),
      (caught: unknown) =>
        caught instanceof PuniWbsRequestFailed &&
        caught.message ===
          'the WBS refused or failed applying 0 commands to work package wp: 409 attempt_running',
    );
    await rejects(
      plans.readSteps({ mcpUrl, apiKey: `${key}x` }, 'wp'),
      (caught: unknown) =>
        caught instanceof PuniWbsRequestFailed &&
        caught.message.endsWith('the token endpoint answered 401 invalid_client'),
    );
    await rejects(
      plans.readSteps({ mcpUrl: 'http://wbs.example/mcp', apiKey: key }, 'wp'),
      (caught: unknown) =>
        caught instanceof PuniWbsRequestFailed &&
        caught.message.endsWith('is not https, or http on loopback'),
    );
  });
});

describe('[p10] the WBS plans scrub what they send', () => {
  test('a note holding a credential is sent as [redacted]', async () => {
    const { calls, mcpUrl } = serveMcp(() => ({ text: JSON.stringify({ results: [] }) }));
    const githubToken = `${['gh', 'p_'].join('')}${'a1B2'.repeat(9)}`;
    const node = { workItemId: 'w', stepId: 's1' };

    await createWbsPlans().applyCommands({ mcpUrl, apiKey: key }, 'wp', [
      { kind: 'endAttempt', ...node, outcome: 'failed', at: 1, note: `push: ${githubToken}` },
    ]);

    expect(calls.map((call) => call.input)).toEqual([
      {
        id: 'wp',
        commands: [
          { kind: 'endAttempt', ...node, outcome: 'failed', at: 1, note: 'push: [redacted]' },
        ],
      },
    ]);
  });
});
