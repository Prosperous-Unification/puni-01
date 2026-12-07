import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { describeCause } from '@puni-monorepo/shared-failures';
import type { PuniWbsPlans, PuniWbsServer, PuniWbsStep } from '@puni-monorepo/shared-ports';
import { PuniWbsRequestFailed } from './failures';

/** Whether `value` is an object that is not an array. */
function isObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** `url` with no trailing slash, refused unless https, or http on loopback, as WBS refuses it. */
function endpointOf(url: string, request: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch (cause) {
    throw new PuniWbsRequestFailed({ details: { request, reason: `${url} is not a URL` }, cause });
  }
  const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname);
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && loopback)) {
    throw new PuniWbsRequestFailed({
      details: { request, reason: `${url} is not https, or http on loopback` },
    });
  }
  return `${parsed.origin}${parsed.pathname.replace(/\/$/u, '')}`;
}

/**
 * A bearer for the MCP endpoint `resource` from the API key `apiKey`: a `client_credentials`
 * request to `<resource>/oauth/token`, the key as HTTP Basic (its credential id as the user, the
 * whole key as the password). A redirect is never followed, so the key goes nowhere else.
 */
async function tokenFor(resource: string, apiKey: string, request: string): Promise<string> {
  const credentialId = /^wbs_mk_([^.]+)\./u.exec(apiKey)?.[1];
  if (credentialId === undefined) {
    throw new PuniWbsRequestFailed({
      details: { request, reason: 'the API key is not a wbs_mk_ key' },
    });
  }
  let response: Response;
  try {
    response = await fetch(`${resource}/oauth/token`, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        authorization: `Basic ${btoa(`${credentialId}:${apiKey}`)}`,
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'application/json',
      },
      body: new URLSearchParams({ resource, grant_type: 'client_credentials' }),
    });
  } catch (cause) {
    throw new PuniWbsRequestFailed({ details: { request, reason: describeCause(cause) }, cause });
  }
  const body: unknown = await response.json().catch(() => undefined);
  const token = isObject(body) ? body['access_token'] : undefined;
  if (response.status !== 200 || typeof token !== 'string') {
    const error = isObject(body) ? body['error'] : undefined;
    const reason = `the token endpoint answered ${String(response.status)}${typeof error === 'string' ? ` ${error}` : ''}`;
    throw new PuniWbsRequestFailed({ details: { request, reason } });
  }
  return token;
}

/**
 * The body WBS answered to tool `name`, as mcp-01 writes it: be-01's JSON, or `null` for
 * `<tool>: HTTP 2xx, no content.`. A refusal, `<tool> was refused: HTTP <status> …` then be-01's
 * body, and mcp-01's own failure are {@link PuniWbsRequestFailed} naming the status and error.
 */
function answerOf(name: string, request: string, outcome: unknown): unknown {
  const content = isObject(outcome) && Array.isArray(outcome['content']) ? outcome['content'] : [];
  const text = content
    .map((part: unknown) =>
      isObject(part) && typeof part['text'] === 'string' ? part['text'] : '',
    )
    .join('\n');
  if (!(isObject(outcome) && outcome['isError'] === true)) {
    if (/^\S+: HTTP 2\d\d, no content\.$/u.test(text)) return null;
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new PuniWbsRequestFailed({ details: { request, reason: `${name} answered no JSON` } });
    }
  }
  const refused = /^\S+ was refused: HTTP (\d{3})[^\n]*(?:\n([\s\S]*))?$/u.exec(text);
  if (refused !== null) {
    const rest = refused[2] ?? '';
    const error = /"error"\s*:\s*"([^"]+)"/u.exec(rest)?.[1];
    throw new PuniWbsRequestFailed({
      details: { request, reason: `${refused[1] ?? ''} ${error ?? rest.slice(0, 200)}`.trim() },
    });
  }
  throw new PuniWbsRequestFailed({ details: { request, reason: text.slice(0, 200) } });
}

/**
 * `transport` as the SDK's {@link Transport}, forwarding every call and handler. The SDK declares
 * its own transport's `sessionId` as `string | undefined` where `Transport` has an optional
 * `string`, which this repository's exact optional types refuse; forwarding needs no cast.
 */
function forwarding(transport: StreamableHTTPClientTransport): Transport {
  return {
    start: () => transport.start(),
    send: (message, options) => transport.send(message, options),
    close: () => transport.close(),
    setProtocolVersion: (version) => {
      transport.setProtocolVersion(version);
    },
    set onclose(handler: () => void) {
      transport.onclose = handler;
    },
    set onerror(handler: (error: Error) => void) {
      transport.onerror = handler;
    },
    set onmessage(handler: NonNullable<Transport['onmessage']>) {
      transport.onmessage = handler;
    },
  };
}

/**
 * Calls tool `name` of the WBS MCP endpoint of `server` with `input` and answers its body, over
 * one connection opened and closed for the call, with a fresh token.
 */
async function callTool(
  server: PuniWbsServer,
  request: string,
  name: string,
  input: Readonly<Record<string, unknown>>,
): Promise<unknown> {
  const resource = endpointOf(server.mcpUrl, request);
  const token = await tokenFor(resource, server.apiKey, request);
  const client = new Client({ name: 'puni', version: '1' });
  const transport = new StreamableHTTPClientTransport(new URL(resource), {
    requestInit: { headers: { authorization: `Bearer ${token}` }, redirect: 'manual' },
  });
  let outcome: unknown;
  try {
    await client.connect(forwarding(transport));
    outcome = await client.callTool({ name, arguments: { ...input } });
  } catch (cause) {
    throw new PuniWbsRequestFailed({ details: { request, reason: describeCause(cause) }, cause });
  } finally {
    await client.close();
  }
  return answerOf(name, request, outcome);
}

/**
 * The {@link PuniWbsPlans} of WBS servers through their MCP endpoint (mcp-01), the only way the
 * platform admits a machine: steps from the tool `getApiWorkPackagesByIdWork-items`, batches
 * through `postApiWorkPackagesByIdCommands`, each tool's input its path parameters and body
 * fields together.
 */
export function createWbsPlans(): PuniWbsPlans {
  return {
    async readSteps(server, workPackageId) {
      const request = `reading the steps of work package ${workPackageId}`;
      const body = await callTool(server, request, 'getApiWorkPackagesByIdWork-items', {
        id: workPackageId,
      });
      const steps = isObject(body) ? body['steps'] : undefined;
      if (!Array.isArray(steps)) {
        throw new PuniWbsRequestFailed({
          details: { request, reason: 'the answer lists no steps' },
        });
      }
      return steps.map((step: unknown): PuniWbsStep => {
        if (!isObject(step) || typeof step['id'] !== 'string') {
          throw new PuniWbsRequestFailed({ details: { request, reason: 'a step has no id' } });
        }
        const code = step['code'];
        return { id: step['id'], code: typeof code === 'string' ? code : null };
      });
    },
    async applyCommands(server, workPackageId, commands) {
      await callTool(
        server,
        `applying ${String(commands.length)} commands to work package ${workPackageId}`,
        'postApiWorkPackagesByIdCommands',
        { id: workPackageId, commands },
      );
    },
  };
}
