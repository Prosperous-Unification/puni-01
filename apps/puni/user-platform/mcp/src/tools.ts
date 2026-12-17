import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { type } from 'arktype';
import {
  accessCatalogue,
  type PuniPermission,
  type PuniSubProfile,
  type PuniTarget,
  targetOf,
} from '@puni-monorepo/user-platform-domain';

/** The name of this server in the targets a delegation names, as `org:<id>/mcp:demo`. */
const serverName = 'demo';

const noteRequest = type({ text: 'string > 0' });

/** Each tool with the permission that opens it, which one OAuth scope of the catalogue grants. */
const tools = {
  whoami: {
    permission: 'mcp-tool.read',
    description: 'Says which agent calls, for which person, in which organization.',
    inputSchema: { type: 'object', properties: {} },
  },
  'add-note': {
    permission: 'mcp-tool.write',
    description: "Adds a note to the organization's notes, kept until the server stops.",
    inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  },
} as const satisfies Record<
  string,
  {
    readonly permission: PuniPermission;
    readonly description: string;
    readonly inputSchema: object;
  }
>;

type PuniToolName = keyof typeof tools;

const isToolName = (name: unknown): name is PuniToolName =>
  typeof name === 'string' && Object.hasOwn(tools, name);

/** Who calls, as the verifier read it from auth's introspection. */
export interface PuniMcpCaller {
  readonly sub: string;
  readonly subProfile: PuniSubProfile;
  readonly person: string;
  readonly organization: string;
}

export interface PuniToolAccess {
  readonly permission: PuniPermission;
  readonly target: PuniTarget;
  /** The scope a client asks for to get `permission`, which a 403 names. */
  readonly scope: string;
}

/** Tools listed in the RFC 9728 document: every scope of the catalogue that opens one of them. */
export const toolScopes = Object.entries(accessCatalogue.scopes)
  .filter(([, permissions]) =>
    Object.values(tools).some(({ permission }) => permissions.includes(permission)),
  )
  .map(([scope]) => scope);

const scopeOf = (permission: PuniPermission) =>
  toolScopes.find((scope) => accessCatalogue.scopes[scope]?.includes(permission)) ?? '';

/**
 * What a JSON-RPC message asks of the caller in `organization`: a call of a tool asks the tool's
 * permission on the tool, and every other message reading the server, its tools included, asks
 * mcp-tool.read on the server. Undefined where the organization makes no target.
 */
export function toolAccessOf(message: unknown, organization: string): PuniToolAccess | undefined {
  const call = type({ method: "'tools/call'", params: { name: 'string' } })(message);
  const name = call instanceof type.errors ? undefined : call.params.name;
  const permission = isToolName(name) ? tools[name].permission : 'mcp-tool.read';
  const part = isToolName(name) ? `/tool:${name}` : '';
  const { value: target } = targetOf(`org:${organization}/mcp:${serverName}${part}`);
  return target && { permission, target, scope: scopeOf(permission) };
}

const textAnswer = (value: unknown) => ({
  content: [{ type: 'text' as const, text: JSON.stringify(value) }],
});

/**
 * An MCP server answering one request of `caller`, whose access the verifier has already judged.
 * `notes` holds each organization's notes.
 */
export function createToolServer(caller: PuniMcpCaller, notes: Map<string, string[]>): McpServer {
  const mcp = new McpServer(
    { name: 'puni-user-platform-mcp', version: '1.0.0' },
    { capabilities: { tools: {} } },
  );
  // The tools' inputs are JSON Schema checked by arktype, so they are set on the protocol's server.
  const { server } = mcp;
  server.setRequestHandler(ListToolsRequestSchema, () => ({
    tools: Object.entries(tools).map(([name, { description, inputSchema }]) => ({
      name,
      description,
      inputSchema,
    })),
  }));
  server.setRequestHandler(CallToolRequestSchema, ({ params }) => {
    const { organization } = caller;
    if (params.name === 'whoami') {
      const { sub, subProfile, person } = caller;
      return textAnswer({ sub, subProfile, person, organization });
    }
    if (params.name !== 'add-note') {
      return { ...textAnswer(`no tool is named ${params.name}`), isError: true };
    }
    const asked = noteRequest(params.arguments ?? {});
    if (asked instanceof type.errors) return { ...textAnswer(asked.summary), isError: true };
    const kept = notes.get(organization) ?? [];
    kept.push(asked.text);
    notes.set(organization, kept);
    return textAnswer({ organization, notes: kept.length });
  });
  return mcp;
}
