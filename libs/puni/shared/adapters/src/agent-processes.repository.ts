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
