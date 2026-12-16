import { errnoOf, isMissingPath } from '@puni-monorepo/shared-failures';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type {
  PuniAgentProfile,
  PuniAdapterRoundRequest,
  PuniSessionAttributes,
  PuniSessionHandle,
  PuniToolPermissions,
} from '@puni-monorepo/shared-ports';
import { PuniAmbientSettingInvalid, PuniIdEmpty, PuniToolFailed } from './failures';

/** Every other variable, a credential above all, reaches an agent only through its profile. */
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

/** Pushing to a path on this host needs no credential, so it is refused too. */
const unpushable: readonly (readonly [string, string])[] = [
  ['credential.helper', ''],
  ['protocol.file.allow', 'never'],
];

function withoutPushing(environment: Readonly<Record<string, string>>): Record<string, string> {
  const rest = Object.fromEntries(
    Object.entries(environment).filter(([name]) => name !== 'SSH_AUTH_SOCK'),
  );
  const counted = rest['GIT_CONFIG_COUNT'] ?? '0';
  const count = Number(counted);
  if (!Number.isInteger(count) || count < 0) {
    throw new PuniAmbientSettingInvalid({
      details: { variable: 'GIT_CONFIG_COUNT', value: counted },
    });
  }
  const settings: Record<string, string> = {};
  unpushable.forEach(([key, value], index) => {
    settings[`GIT_CONFIG_KEY_${String(count + index)}`] = key;
    settings[`GIT_CONFIG_VALUE_${String(count + index)}`] = value;
  });
  return {
    ...rest,
    ...settings,
    GIT_CONFIG_COUNT: String(count + unpushable.length),
    GIT_SSH_COMMAND: 'false',
    GIT_TERMINAL_PROMPT: '0',
  };
}

/** A round's push check still looks for pushes: an agent with a shell can undo this. */
export function agentEnvironment(
  ambient: Readonly<Record<string, string>>,
  {
    agentOwn = [],
    workspace = {},
    added = {},
  }: {
    /** The names of the agent's own variables kept from `ambient`. */
    readonly agentOwn?: readonly string[];
    /** What the run's sandbox sets; its `PUNI_PUSH` decides whether pushing is cut off. */
    readonly workspace?: Readonly<Record<string, string>>;
    /** Set last, over both. */
    readonly added?: Readonly<Record<string, string>>;
  } = {},
): Record<string, string> {
  const environment: Record<string, string> = {};
  for (const [name, value] of Object.entries(ambient)) {
    if (kept.has(name) || agentOwn.includes(name)) environment[name] = value;
  }
  const whole = { ...environment, ...workspace, ...added };
  return workspace['PUNI_PUSH'] === 'forbidden' ? withoutPushing(whole) : whole;
}

/** No other git setting: `GIT_CONFIG_*` overrides hooks or local paths of repos tests make. */
export function checkedEnvironment(
  ambient: Readonly<Record<string, string>>,
): Record<string, string> {
  const rest = Object.fromEntries(
    Object.entries(agentEnvironment(ambient)).filter(([name]) => name !== 'SSH_AUTH_SOCK'),
  );
  return {
    ...rest,
    ...(ambient['PUNI_HEAVY_DELEGATION'] === undefined
      ? {}
      : { PUNI_HEAVY_DELEGATION: ambient['PUNI_HEAVY_DELEGATION'] }),
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'credential.helper',
    GIT_CONFIG_VALUE_0: '',
    GIT_SSH_COMMAND: 'false',
    GIT_TERMINAL_PROMPT: '0',
    PUNI_PUSH: 'forbidden',
  };
}

/** Percent-encoded, as OpenTelemetry asks, so a comma or `=` in a value cannot split it. */
export function sessionVariables(session: PuniSessionAttributes): Record<string, string> {
  const pairs = Object.entries(session).map(
    ([name, value]) => `${name}=${encodeURIComponent(value)}`,
  );
  return pairs.length === 0 ? {} : { OTEL_RESOURCE_ATTRIBUTES: pairs.join(',') };
}

/** Only for a gateway the profile names: a vendor is never told who started a run. */
export function sessionHeaders(
  session: PuniSessionAttributes,
  endpoint: PuniAgentProfile['endpoint'],
): Record<string, string> {
  if (endpoint.kind !== 'gateway') return {};
  return Object.fromEntries(
    Object.entries(session).map(([name, value]) => [
      `x-puni-${name.replace(/^puni\./u, '').replaceAll(/[._]/gu, '-')}`,
      encodeURIComponent(value),
    ]),
  );
}

/** Shared by an agent's CLI and ACP forms, so both find the same host login. */
const ownVariables: ReadonlyMap<string, readonly string[]> = new Map([
  ['claude', ['CLAUDE_CONFIG_DIR']],
  ['codex', ['CODEX_HOME']],
  ['gemini', ['GEMINI_CLI_HOME']],
]);

const cloudVariables: ReadonlyMap<string, readonly string[]> = new Map([
  [
    'aws',
    [
      'AWS_PROFILE',
      'AWS_REGION',
      'AWS_DEFAULT_REGION',
      'AWS_ACCESS_KEY_ID',
      'AWS_SECRET_ACCESS_KEY',
      'AWS_SESSION_TOKEN',
      'AWS_CONFIG_FILE',
      'AWS_SHARED_CREDENTIALS_FILE',
    ],
  ],
  [
    'gcp',
    [
      'GOOGLE_APPLICATION_CREDENTIALS',
      'CLOUD_ML_REGION',
      'ANTHROPIC_VERTEX_PROJECT_ID',
      'GOOGLE_CLOUD_PROJECT',
    ],
  ],
]);

/** A cloud's variables only when the credential is its identity: no round inherits cloud keys. */
export function agentVariableNames(
  agent: string,
  profile: Pick<PuniAgentProfile, 'credential'>,
): readonly string[] {
  const cloud =
    profile.credential.source === 'cloudIdentity'
      ? (cloudVariables.get(profile.credential.cloud) ?? [])
      : [];
  return [...(ownVariables.get(agent) ?? []), ...cloud];
}

export function processAmbientNames(
  agent: string,
  profile: Pick<PuniAgentProfile, 'credential'>,
): readonly string[] {
  return [...kept, ...agentVariableNames(agent, profile)];
}

/** A conversation only now opening gets the whole task, whatever the round asks. */
export function roundPrompt(
  round: Pick<
    PuniAdapterRoundRequest,
    'ask' | 'instructions' | 'input' | 'replySchema' | 'conversation'
  >,
): string {
  const reply = `answer with one JSON value that meets this schema:\n${JSON.stringify(round.replySchema)}`;
  const task = `${round.instructions}\n\nThe input:\n${JSON.stringify(round.input, null, 2)}\n\nThen ${reply}`;
  const { ask } = round;
  if (round.conversation.kind === 'opening') {
    return ask.kind === 'refusal' ? `${task}\n\nAn earlier reply was refused: ${ask.reason}` : task;
  }
  switch (ask.kind) {
    case 'task':
      return task;
    case 'refusal':
      return `Your reply was refused: ${ask.reason}\n\nDo the task again and ${reply}`;
    case 'unfinished':
      return `Your last turn was cut short. Finish the task and ${reply}`;
  }
}

/** A shell edits and fetches whatever the tool list says. */
export function shellProblem(tools: PuniToolPermissions): string | undefined {
  if (tools.execute !== 'allowed') return undefined;
  const forbidden = (['edit', 'fetch'] as const).filter((kind) => tools[kind] === 'forbidden');
  return forbidden.length === 0
    ? undefined
    : `an agent allowed to execute commands can ${forbidden.join(' and ')} through them, so ${forbidden.join(' and ')} cannot be forbidden while execute is allowed`;
}

export function allowedKinds(tools: PuniToolPermissions): (keyof PuniToolPermissions)[] {
  return (['read', 'edit', 'execute', 'fetch'] as const).filter(
    (kind) => tools[kind] === 'allowed',
  );
}

export const stopGraceMs = 2000;

export async function stopGroup(pid: number, exited: Promise<number>): Promise<void> {
  const signalGroup = (signal: NodeJS.Signals) => {
    try {
      process.kill(-pid, signal);
    } catch (cause) {
      // The group has ended already.
      if (errnoOf(cause) !== 'ESRCH') throw cause;
    }
  };
  signalGroup('SIGTERM');
  const ended = await Promise.race([
    exited.then(() => true),
    Bun.sleep(stopGraceMs).then(() => false),
  ]);
  if (!ended) signalGroup('SIGKILL');
}

export function stopOnAbort(
  child: { readonly pid: number; readonly exited: Promise<number> },
  signal: AbortSignal,
): () => void {
  const stop = () => {
    void stopGroup(child.pid, child.exited);
  };
  signal.addEventListener('abort', stop, { once: true });
  if (signal.aborted) stop();
  return () => {
    signal.removeEventListener('abort', stop);
  };
}

function isSessionHandle(value: unknown): value is PuniSessionHandle {
  return typeof value === 'string' && value !== '';
}

/** LangGraph makes a conversation's id a UUID, so it names its session too. */
export function sessionNamed(id: string): PuniSessionHandle {
  if (!isSessionHandle(id)) throw new PuniIdEmpty({ details: { kind: 'a conversation id' } });
  return id;
}

export function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** An agent directory's AGENTS.md, else `undefined`: it binds any agent puni starts as a person. */
export function readRepositoryInstructions(directory: string): string | undefined {
  const path = join(directory, 'AGENTS.md');
  return existsSync(path) ? readFileSync(path, 'utf8') : undefined;
}

/** `text` after the repository's AGENTS.md, for an agent that does not read that file itself. */
export function afterRepositoryInstructions(text: string, agents: string | undefined): string {
  return agents === undefined
    ? text
    : `The AGENTS.md of the repository you work in, which binds this task:\n\n${agents.trimEnd()}\n\n${text}`;
}

/** A command that is not there, or is there but cannot be run: the round is blocked by it. */
export function isUnusableCommand(cause: unknown): boolean {
  return ['ENOENT', 'ENOTDIR', 'EACCES', 'ENOEXEC'].includes(errnoOf(cause) ?? '');
}

/** Linux start ticks and process group distinguish a live workload, including a stopped one. */
export function workloadProcess(
  pid: number,
  readText: (path: string) => string = (path) => readFileSync(path, 'utf8'),
) {
  let stat: string;
  try {
    stat = readText(`/proc/${String(pid)}/stat`);
  } catch (cause) {
    if (isMissingPath(cause) || errnoOf(cause) === 'ESRCH') return undefined;
    throw cause;
  }
  // Field 2 is parenthesized and can itself contain spaces and closing parentheses.
  const [state, parent, group, ...fields] = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  if (state === 'Z' || state === 'X') return undefined;
  const start = fields[16]; // Field 22, in clock ticks since boot.
  if (!start || !Number(group) || (!Number(parent) && parent !== '0')) {
    throw new PuniToolFailed({
      details: { tool: '/proc', reason: `unreadable process identity for ${String(pid)}` },
    });
  }
  return { pid, parent: Number(parent), group: Number(group), start };
}
