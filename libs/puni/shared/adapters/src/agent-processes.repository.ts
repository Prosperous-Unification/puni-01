import type { AgentRound, SessionHandle, ToolPermissions } from '@puni-monorepo/shared-ports';

/**
 * The ambient variables an agent's process keeps: what a program needs to run on this host, its
 * locale and terminal, and where the host keeps its own configuration. Every other variable,
 * a credential above all, reaches the agent only when a profile puts it there.
 */
const kept = new Set([
  'HOME',
  'PATH',
  'USER',
  'LOGNAME',
  'SHELL',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TERM',
  'TMPDIR',
  'TZ',
  'XDG_CONFIG_HOME',
  'XDG_DATA_HOME',
  'XDG_STATE_HOME',
  'XDG_CACHE_HOME',
  'XDG_RUNTIME_DIR',
  'SSH_AUTH_SOCK',
]);

/**
 * The environment of an agent's process: the kept ambient variables, the ones the agent itself
 * names in `agentOwn` (where it keeps its login, say), the run's workspace's own, and `added`,
 * which the profile's credential and endpoint decide.
 */
export function agentEnvironment(
  ambient: Readonly<Record<string, string>>,
  agentOwn: readonly string[],
  workspace: Readonly<Record<string, string>>,
  added: Readonly<Record<string, string>>,
): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const [name, value] of Object.entries(ambient)) {
    if (kept.has(name) || agentOwn.includes(name)) environment[name] = value;
  }
  return { ...environment, ...workspace, ...added };
}

/** The prompt of a round: the task with its input and reply schema, or what follows a reply. */
export function roundPrompt(
  round: Pick<AgentRound, 'ask' | 'instructions' | 'input' | 'replySchema'>,
): string {
  const reply = `Answer with one JSON value that meets this schema:\n${JSON.stringify(round.replySchema)}`;
  switch (round.ask.kind) {
    case 'task':
      return `${round.instructions}\n\nThe input:\n${JSON.stringify(round.input, null, 2)}\n\n${reply}`;
    case 'refusal':
      return `Your reply was refused: ${round.ask.reason}\n\nDo the task again and ${reply.charAt(0).toLowerCase()}${reply.slice(1)}`;
    case 'unfinished':
      return `Your last turn was cut short. Finish the task and ${reply.charAt(0).toLowerCase()}${reply.slice(1)}`;
  }
}

/** Every tool kind `tools` allows. */
export function allowedKinds(tools: ToolPermissions): (keyof ToolPermissions)[] {
  return (['read', 'edit', 'execute', 'fetch'] as const).filter(
    (kind) => tools[kind] === 'allowed',
  );
}

/** Whether `value` names a session: a string that is not empty. */
function isSessionHandle(value: unknown): value is SessionHandle {
  return typeof value === 'string' && value !== '';
}

/**
 * The session handle an agent that takes a caller's session id is given for `id`: a
 * conversation's id, which LangGraph made a UUID, names its session too.
 */
export function sessionNamed(id: string): SessionHandle {
  if (!isSessionHandle(id)) throw new Error('a conversation id is never empty');
  return id;
}

/** Whether `value` is a plain JSON object. */
export function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * A strict form of `schema`, as an agent that accepts strict schemas only needs it, and how to
 * turn a reply to it back into a reply to `schema`; or why it has none. Every object closes its
 * properties and requires them all, an optional one may then be `null`, which `relax` drops.
 */
export function strictSchema(
  schema: Readonly<Record<string, unknown>>,
):
  | { readonly strict: Record<string, unknown>; relax(value: unknown): unknown }
  | { readonly problem: string } {
  if (schema['type'] !== 'object' || !isRecord(schema['properties'])) {
    return {
      problem: 'the reply schema is not an object with properties, so no strict form of it exists',
    };
  }
  return { strict: strictOf(schema), relax: (value) => relaxed(schema, value) };
}

/** The strict form of `schema` and every schema inside it. */
function strictOf(schema: Readonly<Record<string, unknown>>): Record<string, unknown> {
  if (schema['type'] === 'array' && isRecord(schema['items'])) {
    return { ...schema, items: strictOf(schema['items']) };
  }
  const { properties } = schema;
  if (schema['type'] !== 'object' || !isRecord(properties)) return { ...schema };
  const required = Array.isArray(schema['required']) ? schema['required'] : [];
  const strictProperties: Record<string, unknown> = {};
  for (const [name, property] of Object.entries(properties)) {
    const strict = isRecord(property) ? strictOf(property) : property;
    strictProperties[name] = required.includes(name)
      ? strict
      : { anyOf: [strict, { type: 'null' }] };
  }
  return {
    ...schema,
    properties: strictProperties,
    required: Object.keys(properties),
    additionalProperties: false,
  };
}

/** `value`, a reply to the strict form of `schema`, with the `null` of each optional property dropped. */
function relaxed(schema: Readonly<Record<string, unknown>>, value: unknown): unknown {
  if (schema['type'] === 'array' && isRecord(schema['items']) && Array.isArray(value)) {
    const items = schema['items'];
    return value.map((element: unknown) => relaxed(items, element));
  }
  const { properties } = schema;
  if (!isRecord(properties) || !isRecord(value)) return value;
  const required = Array.isArray(schema['required']) ? schema['required'] : [];
  const kept: Record<string, unknown> = {};
  for (const [name, member] of Object.entries(value)) {
    if (member === null && !required.includes(name)) continue;
    const property = properties[name];
    kept[name] = isRecord(property) ? relaxed(property, member) : member;
  }
  return kept;
}
