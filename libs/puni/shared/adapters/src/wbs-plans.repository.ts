import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { corj, describeCause, scrubbedFields } from '@puni-monorepo/shared-failures';
import type { PuniWbsPlans, PuniWbsServer, PuniWbsStep } from '@puni-monorepo/shared-ports';
import { PuniWbsRequestFailed } from './failures';
import type { PuniWbsMcpCall } from './wbs-runtime-journal.repository';
import { createWbsStepRuns } from './wbs-step-run.repository';

function isObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Refused unless https, or http on loopback, as WBS refuses it. */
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

/** A redirect is never followed, so the key goes nowhere else. */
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
  const body: unknown = await response
    .json()
    .catch((cause: unknown) => ({ error: `its body is no JSON: ${describeCause(cause)}` }));
  const token = isObject(body) ? body['access_token'] : undefined;
  if (response.status !== 200 || typeof token !== 'string') {
    const error = isObject(body) ? body['error'] : undefined;
    const reason = `the token endpoint answered ${String(response.status)}${typeof error === 'string' ? ` ${corj.scrubText(error)}` : ''}`;
    throw new PuniWbsRequestFailed({ details: { request, reason } });
  }
  return token;
}

/** Prefer the typed MCP envelope and accept text from older WBS servers. */
function answerOf(name: string, request: string, outcome: unknown): unknown {
  if (isObject(outcome) && isObject(outcome['structuredContent'])) {
    const structured = outcome['structuredContent'];
    if (outcome['isError'] !== true && 'result' in structured) return structured['result'];
    const status = structured['status'];
    const refusal = structured['refusal'];
    if (
      outcome['isError'] === true &&
      typeof status === 'number' &&
      Number.isInteger(status) &&
      status >= 400 &&
      status < 500 &&
      isObject(refusal) &&
      typeof refusal['error'] === 'string'
    )
      throw new PuniWbsRequestFailed({
        details: { request, reason: `${String(status)} ${corj.scrubText(refusal['error'])}` },
      });
  }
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

/** The SDK's `sessionId: string | undefined` fails exact optional types; forwarding needs no cast. */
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

/** Shares one authenticated MCP connection across all calls made by a workflow operation. */
async function withWbsMcp<Value>(
  server: PuniWbsServer,
  request: string,
  run: (call: PuniWbsMcpCall) => Promise<Value>,
): Promise<Value> {
  const resource = endpointOf(server.mcpUrl, request);
  const token = await tokenFor(resource, server.apiKey, request);
  const client = new Client({ name: 'puni', version: '1' });
  const transport = new StreamableHTTPClientTransport(new URL(resource), {
    requestInit: { headers: { authorization: `Bearer ${token}` }, redirect: 'manual' },
  });
  try {
    await client.connect(forwarding(transport));
  } catch (cause) {
    await client.close();
    throw new PuniWbsRequestFailed({ details: { request, reason: describeCause(cause) }, cause });
  }
  try {
    return await run((name, input) => client.callTool({ name, arguments: scrubbedFields(input) }));
  } finally {
    await client.close();
  }
}

/** Calls the tool `name` of mcp-01 with `input`, its failure text scrubbed as it is sent. */
async function callTool(
  server: PuniWbsServer,
  request: string,
  name: string,
  input: Readonly<Record<string, unknown>>,
): Promise<unknown> {
  return withWbsMcp(server, request, async (call) => {
    let outcome: unknown;
    try {
      outcome = await call(name, input);
    } catch (cause) {
      throw new PuniWbsRequestFailed({ details: { request, reason: describeCause(cause) }, cause });
    }
    return answerOf(name, request, outcome);
  });
}

/** Through mcp-01, the only way the platform admits a machine. */
export function createWbsPlans(): PuniWbsPlans {
  return {
    ...createWbsStepRuns(withWbsMcp),
    async readSteps(server, workPackageId) {
      const request = `reading the steps of work package ${workPackageId}`;
      const body = await callTool(server, request, 'getApiWorkPackagesById', {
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
