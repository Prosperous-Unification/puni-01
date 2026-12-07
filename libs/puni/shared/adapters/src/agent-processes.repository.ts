import type {
  PuniAgentProfile,
  PuniAdapterRoundRequest,
  PuniSessionAttributes,
  PuniSessionHandle,
  PuniToolPermissions,
} from '@puni-monorepo/shared-ports';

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
 * The git settings of an agent that may not push: no credential helper, and no pushing to a
 * path on this host, which needs no credential.
 */
const unpushable: readonly (readonly [string, string])[] = [
  ['credential.helper', ''],
  ['protocol.file.allow', 'never'],
];

/**
 * `environment` with git's means of pushing taken away: no SSH agent, ssh that always fails,
 * no prompt for a password, and the {@link unpushable} settings added after any
 * `GIT_CONFIG_*` settings it has.
 */
function withoutPushing(environment: Readonly<Record<string, string>>): Record<string, string> {
  const rest = Object.fromEntries(
    Object.entries(environment).filter(([name]) => name !== 'SSH_AUTH_SOCK'),
  );
  const counted = rest['GIT_CONFIG_COUNT'] ?? '0';
  const count = Number(counted);
  if (!Number.isInteger(count) || count < 0) {
    throw new Error(`GIT_CONFIG_COUNT is ${counted}, which is not a count of git settings`);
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

/**
 * The environment of an agent's process: the kept ambient variables, the ones the agent itself
 * names in `agentOwn` (where it keeps its login, say), the run's workspace's own, and `added`,
 * which the profile's credential and endpoint decide. Where the workspace's `PUNI_PUSH` is
 * `forbidden`, git gets no way to push (see {@link withoutPushing}); a round's push check still
 * looks for pushes, as an agent with a shell can undo what its environment says.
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
  const whole = { ...environment, ...workspace, ...added };
  return workspace['PUNI_PUSH'] === 'forbidden' ? withoutPushing(whole) : whole;
}

/**
 * The variables a build's test or gate runs with: the ambient ones {@link kept} keeps, with no SSH
 * agent, ssh that always fails, no password prompt, no credential helper and `PUNI_PUSH=forbidden`,
 * so it cannot push. It sets no other git setting: tests make git repositories of their own, and a
 * `GIT_CONFIG_*` hooks path or a ban on local paths would override what each of them says.
 */
export function checkedEnvironment(
  ambient: Readonly<Record<string, string>>,
): Record<string, string> {
  const rest = Object.fromEntries(
    Object.entries(agentEnvironment(ambient, [], {}, {})).filter(
      ([name]) => name !== 'SSH_AUTH_SOCK',
    ),
  );
  return {
    ...rest,
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'credential.helper',
    GIT_CONFIG_VALUE_0: '',
    GIT_SSH_COMMAND: 'false',
    GIT_TERMINAL_PROMPT: '0',
    PUNI_PUSH: 'forbidden',
  };
}

/**
 * The variable that tells an agent's OpenTelemetry what its session belongs to: `session` as
 * `OTEL_RESOURCE_ATTRIBUTES`. Each value is percent-encoded, as the OpenTelemetry specification
 * asks, so a comma or an equals sign in a value can't split it. None when `session` is empty.
 */
export function sessionVariables(session: PuniSessionAttributes): Record<string, string> {
  const pairs = Object.entries(session).map(
    ([name, value]) => `${name}=${encodeURIComponent(value)}`,
  );
  return pairs.length === 0 ? {} : { OTEL_RESOURCE_ATTRIBUTES: pairs.join(',') };
}

/**
 * `session` as request headers a gateway can log: `puni.run.id` becomes `x-puni-run-id`, and
 * `gen_ai.request.model` becomes `x-puni-gen-ai-request-model`. Values are percent-encoded, so
 * none can end a header early. Only a gateway the profile names gets them: a vendor is never told
 * who started a run or what it works on. They describe the call and prove nothing, since an agent
 * with a shell can send any header.
 */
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

/**
 * The variables each agent keeps its own configuration and login in, by agent name, shared by its
 * CLI and its ACP form so both find the same login on the host.
 */
const ownVariables: ReadonlyMap<string, readonly string[]> = new Map([
  ['claude', ['CLAUDE_CONFIG_DIR']],
  ['codex', ['CODEX_HOME']],
  ['gemini', ['GEMINI_CLI_HOME']],
]);

/** The variables a host's identity in each cloud is read from. */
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

/**
 * The ambient variables `agent` keeps on a round of `profile`: its own configuration's, and a
 * cloud's only when the profile's credential is that cloud's identity, so no other round inherits
 * the host's cloud keys.
 */
export function agentVariables(
  agent: string,
  profile: Pick<PuniAgentProfile, 'credential'>,
): readonly string[] {
  const cloud =
    profile.credential.source === 'cloudIdentity'
      ? (cloudVariables.get(profile.credential.cloud) ?? [])
      : [];
  return [...(ownVariables.get(agent) ?? []), ...cloud];
}

/**
 * The host variables an agent run as a process reads on a round of `profile`: the {@link kept}
 * ones, and {@link agentVariables}.
 */
export function processAmbientNames(
  agent: string,
  profile: Pick<PuniAgentProfile, 'credential'>,
): readonly string[] {
  return [...kept, ...agentVariables(agent, profile)];
}

/**
 * The prompt of a round: the task with its input and reply schema; or, in a conversation the agent
 * already had, what follows its last turn. A conversation only now opening gets the whole task
 * whatever the round asks, with the reason its last reply was refused when it was.
 */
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

/**
 * Why `tools` cannot be enforced on an agent with a shell, or `undefined` when they can: a shell
 * edits and fetches whatever its tool list says, so an agent allowed to execute cannot be kept
 * from editing or fetching.
 */
export function shellProblem(tools: PuniToolPermissions): string | undefined {
  if (tools.execute !== 'allowed') return undefined;
  const forbidden = (['edit', 'fetch'] as const).filter((kind) => tools[kind] === 'forbidden');
  return forbidden.length === 0
    ? undefined
    : `an agent allowed to execute commands can ${forbidden.join(' and ')} through them, so ${forbidden.join(' and ')} cannot be forbidden while execute is allowed`;
}

/** Every tool kind `tools` allows. */
export function allowedKinds(tools: PuniToolPermissions): (keyof PuniToolPermissions)[] {
  return (['read', 'edit', 'execute', 'fetch'] as const).filter(
    (kind) => tools[kind] === 'allowed',
  );
}

/** How long a stopped agent has to end on SIGTERM before its process group is killed. */
export const stopGraceMs = 2000;

/**
 * Stops the process group of `pid`, an agent started in a group of its own: SIGTERM, then
 * SIGKILL when it has not ended {@link stopGraceMs} later.
 */
export async function stopGroup(pid: number, exited: Promise<number>): Promise<void> {
  const signalGroup = (signal: NodeJS.Signals) => {
    try {
      process.kill(-pid, signal);
    } catch {
      // The group has ended already.
    }
  };
  signalGroup('SIGTERM');
  const ended = await Promise.race([
    exited.then(() => true),
    Bun.sleep(stopGraceMs).then(() => false),
  ]);
  if (!ended) signalGroup('SIGKILL');
}

/**
 * Stops the process group of `child` (see {@link stopGroup}) once `signal` aborts, at once when it
 * has aborted already; answers the function that stops watching.
 */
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

/** Whether `value` names a session: a string that is not empty. */
function isSessionHandle(value: unknown): value is PuniSessionHandle {
  return typeof value === 'string' && value !== '';
}

/**
 * The session handle an agent that takes a caller's session id is given for `id`: a
 * conversation's id, which LangGraph made a UUID, names its session too.
 */
export function sessionNamed(id: string): PuniSessionHandle {
  if (!isSessionHandle(id)) throw new Error('a conversation id is never empty');
  return id;
}

/** Whether `value` is a plain JSON object. */
export function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
