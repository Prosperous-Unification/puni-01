import type { SecretRef } from './secret-store.port';
import type { SandboxKind } from './run-sandboxes.port';

/** A string that only means one thing: `Brand` keeps one kind of name from standing for another. */
type Branded<Brand extends string> = string & { readonly [brand in `puni${Brand}`]: true };

/** The name of a strategy an agent is reached by: `cli`, `acp`, `api`, or one an adapter adds. */
export type StrategyName = string;
/** The name of an agent or provider within its strategy: `claude`, `codex`, `anthropic`, … */
export type AgentName = string;
/** A model's id as its agent or provider names it. */
export type ModelId = string;
/** An effort level as its agent or provider names it: `low`, `high`, `xhigh`, … */
export type EffortId = string;
/** The name of a cloud whose identity a host has: `aws`, `gcp`, `azure`, … */
export type CloudName = string;
/** The name of a login the host's configuration names, which rounds on it share. */
export type LoginName = string;
/** The name of a profile in the host's configuration. */
export type ProfileName = Branded<'ProfileName'>;
/** A hint a task gives about the profile it suits, `deep` or `quick`, which the host maps. */
export type ProfileHint = Branded<'ProfileHint'>;
/** The key LangGraph gives one execution of a node, the same when it replays that execution. */
export type ExecutionKey = Branded<'ExecutionKey'>;
/** The id puni gives a task's conversation with its agent, from its first round. */
export type ConversationId = Branded<'ConversationId'>;
/** An agent's own handle on a session, as it names it: what resumes the conversation. */
export type SessionHandle = Branded<'SessionHandle'>;

/**
 * The agent a profile performs with: its strategy and its agent within it, and fields its adapter
 * reads. Each adapter owns its spec's type; the union of them exists only where the host installs
 * the adapters.
 */
export interface AgentSpec {
  readonly strategy: StrategyName;
  readonly agent: AgentName;
}

/** The model a profile performs with, always named, and the effort, the agent's default when absent. */
export interface ModelChoice {
  readonly model: ModelId;
  readonly effort?: EffortId | undefined;
}

/** How a secret given as a credential is used, which decides what an adapter passes it as. */
export type SecretUse = 'apiKey' | 'subscriptionToken' | 'bearerToken';

/**
 * Where a profile's credential comes from: the login on the host the agent already has, naming
 * the host login rounds on it share; a secret, by reference, and how it is used; or the host's
 * identity in a cloud.
 */
export type CredentialSource =
  | { readonly source: 'hostLogin'; readonly login?: LoginName | undefined }
  | { readonly source: 'secret'; readonly ref: SecretRef; readonly use: SecretUse }
  | { readonly source: 'cloudIdentity'; readonly cloud: CloudName };

/** Where a profile's agent sends its requests: the vendor's own service, or a gateway at `baseUrl`. */
export type Endpoint =
  { readonly kind: 'vendor' } | { readonly kind: 'gateway'; readonly baseUrl: string };

/** Whether something is allowed. */
export type Permission = 'allowed' | 'forbidden';

/** The tools an agent may use, by ACP's kinds of tool rather than by any one agent's tool names. */
export interface ToolPermissions {
  readonly read: Permission;
  readonly edit: Permission;
  readonly execute: Permission;
  readonly fetch: Permission;
}

/** What a performed task may do beyond its tools: perform on a subscription, push, open a pull request. */
export interface AgentPermissions {
  readonly subscriptionLogin: Permission;
  readonly push: Permission;
  readonly pullRequest: Permission;
  readonly tools: ToolPermissions;
}

/** A permission an impediment can name. */
export type PermissionName = 'subscriptionLogin' | 'push' | 'pullRequest';

/** How many refused rounds in a row a task is performed for, and how long one round may take. */
export interface RoundLimits {
  readonly refusals: number;
  readonly roundTimeoutMs: number;
}

/** A profile as an adapter performs with it: every axis, its defaults applied. */
export interface AgentProfile<Spec extends AgentSpec = AgentSpec> {
  readonly name: ProfileName;
  readonly agent: Spec;
  readonly model: ModelChoice;
  readonly credential: CredentialSource;
  readonly endpoint: Endpoint;
  readonly permissions: AgentPermissions;
  readonly limits: RoundLimits;
}

/** A value read from configuration, or why it is not one. */
export type Readable<Value> = { readonly value: Value } | { readonly problem: string };

/**
 * The login a round would run on, found without performing and without reading a secret: how it
 * bills, `unknown` taken as a subscription, the agent's own name for its method, and the account
 * where the agent names one: `sha256:` and the first 16 hex digits of the hash of an address,
 * lower-cased, so two accounts can be told apart without the address being kept.
 */
export interface ObservedLogin {
  readonly billing: 'subscription' | 'metered' | 'unknown';
  readonly method: string;
  readonly account?: string | undefined;
}

/** What stops a round until someone outside the run acts, each naming what is wanting. */
export type Impediment =
  | { readonly kind: 'adapter'; readonly strategy: string; readonly agent: string }
  | { readonly kind: 'agentCommand'; readonly command: string }
  | {
      readonly kind: 'login';
      readonly expected: string;
      readonly found: string | undefined;
      readonly how: string;
    }
  | { readonly kind: 'secret'; readonly ref: SecretRef; readonly problem: string }
  | { readonly kind: 'permission'; readonly permission: PermissionName }
  | { readonly kind: 'quota'; readonly resetsAt?: string | undefined }
  | { readonly kind: 'profile'; readonly task: string; readonly problem: string }
  | { readonly kind: 'host'; readonly host: string };

/** What a round ran on and spent: the model, the login, and the usage its agent reported. */
export interface RoundReceipt {
  /**
   * The model that answered, as the agent reports it, its full id where it gives one; the
   * profile's model where the agent names none, as `codex exec` does. Two rounds of one model can
   * still differ here, one naming it by an alias and one by its id, so whoever compares receipts
   * resolves the names first, as the scorer check does.
   */
  readonly model: string;
  readonly login: ObservedLogin;
  readonly usage?:
    | {
        readonly inputTokens?: number | undefined;
        readonly outputTokens?: number | undefined;
        readonly costUsd?: number | undefined;
      }
    | undefined;
}

/** A task's conversation with its agent: opened by this round, or continued in a session. */
export type Conversation =
  | { readonly kind: 'opening'; readonly id: ConversationId }
  | {
      readonly kind: 'continuing';
      readonly id: ConversationId;
      readonly session: SessionHandle;
    };

/**
 * What a round asks: the task, from its start; a reply again, the last one refused for `reason`,
 * with that `reply` as the agent gave it when puni performed the round that gave it; or the final
 * reply of a round a step that stopped left unfinished.
 */
export type RoundAsk =
  | { readonly kind: 'task' }
  | { readonly kind: 'refusal'; readonly reason: string; readonly reply?: string | undefined }
  | { readonly kind: 'unfinished' };

/** Something a round reports while it runs, which the engine passes to its caller's observer. */
export interface RoundProgress {
  readonly kind: string;
  readonly text?: string | undefined;
}

/** A JSON schema, as a task's reply is checked against. */
export type JsonSchema = Readonly<Record<string, unknown>>;

/**
 * What a round's session belongs to, as OpenTelemetry attribute names and their values: the run,
 * its workflow, the WBS project, package and item it works on, who started it, the host, the task,
 * and the profile's agent, model and effort. A value the run does not have is left out, never made
 * up. Adapters give it to the agent as `OTEL_RESOURCE_ATTRIBUTES` and as `x-puni-*` request
 * headers, so the agent's own telemetry and a gateway's log both say which run a call was for.
 */
export type SessionAttributes = Readonly<Record<string, string>>;

/**
 * Where a round's agent sends its own telemetry: `off` when the host's `telemetry.json` names no
 * collector, so the round gets no telemetry setting; `on`, with the collector's OTLP/HTTP base
 * address and the round's W3C `traceparent`, which makes the agent's spans children of the round.
 */
export type RoundTelemetry =
  | { readonly kind: 'off' }
  | { readonly kind: 'on'; readonly endpoint: string; readonly traceparent: string };

/** One round of a task, as its adapter performs it. */
export interface AgentRound<Spec extends AgentSpec = AgentSpec> {
  readonly profile: AgentProfile<Spec>;
  /** What the round's session belongs to: see {@link SessionAttributes}. */
  readonly session: SessionAttributes;
  /** Where the round's agent sends its telemetry: see {@link RoundTelemetry}. */
  readonly telemetry: RoundTelemetry;
  readonly executionKey: ExecutionKey;
  readonly conversation: Conversation;
  readonly ask: RoundAsk;
  readonly task: string;
  readonly instructions: string;
  readonly input: unknown;
  readonly replySchema: JsonSchema;
  /**
   * The run's workspace: the directory every task of the run works in, its variables, and whether
   * it is a worktree of puni's own or the person's workspace.
   */
  readonly workspace: {
    readonly kind: SandboxKind;
    readonly directory: string;
    readonly environment: Readonly<Record<string, string>>;
  };
  /** The variables of the host's process that {@link AgentAdapter.ambientNames} names, those set. */
  readonly ambient: Readonly<Record<string, string>>;
  /** The profile's secret credential, resolved for this round, or `undefined` for one it has none of. */
  credential(): Promise<string | undefined>;
  reportProgress(progress: RoundProgress): void;
  /** Keeps the agent's own session handle the moment the agent names it. */
  rememberSession(session: SessionHandle): Promise<void>;
  /** Keeps the process the round runs its agent in, so a later step can stop it. */
  rememberProcess(pid: number): Promise<void>;
}

/**
 * How a round ended: `replied`, with the reply its adapter extracted; `unreadable`, text no reply
 * could be extracted from, a refused round; `blocked` by an impediment; `failed`; `unsupported`,
 * a reply schema the agent cannot be held to; `timedOut` after its limit; or `cancelled`, its step
 * stopped, the round left for the next step to adopt.
 */
export type RoundOutcome =
  | { readonly kind: 'replied'; readonly reply: unknown; readonly receipt: RoundReceipt }
  | { readonly kind: 'unreadable'; readonly text: string; readonly receipt: RoundReceipt }
  | {
      readonly kind: 'blocked';
      readonly by: Impediment;
      readonly receipt?: RoundReceipt | undefined;
    }
  | {
      readonly kind: 'failed';
      readonly reason: string;
      readonly receipt?: RoundReceipt | undefined;
    }
  | { readonly kind: 'unsupported'; readonly what: 'replySchema'; readonly reason: string }
  | { readonly kind: 'timedOut'; readonly afterMs: number }
  | { readonly kind: 'cancelled' };

/**
 * How an agent's conversation continues across rounds: in a session whose id puni chose
 * (`chosenId`), in one the agent named (`reportedId`), or by replaying it (`none`).
 */
export type Continuation = 'chosenId' | 'reportedId' | 'none';

/**
 * The port an agent is performed through, one adapter per strategy and agent. An adapter reads
 * its own part of a profile, says which tool permissions it can enforce, observes the login a
 * round would run on, and performs a round. It never reads a secret to observe a login, and
 * builds its agent's environment from an allow-list, so a profile's credential is the one used.
 */
export interface AgentAdapter<Spec extends AgentSpec = AgentSpec> {
  readonly strategy: StrategyName;
  readonly agent: AgentName;
  readonly continuation: Continuation;
  readSpec(value: unknown): Readable<Spec>;
  readModel(value: unknown): Readable<ModelChoice>;
  readPermissions(tools: ToolPermissions): Readable<ToolPermissions>;
  /**
   * The host variables this adapter reads for a round or a login of `profile`. The engine hands it
   * those alone, so no other host variable, such as an unrelated credential, reaches it.
   */
  ambientNames(profile: AgentProfile<Spec>): readonly string[];
  observeLogin(
    profile: AgentProfile<Spec>,
    ambient: Readonly<Record<string, string>>,
  ): Promise<
    | { readonly kind: 'observed'; readonly login: ObservedLogin }
    | { readonly kind: 'blocked'; readonly by: Impediment }
  >;
  performRound(round: AgentRound<Spec>, signal: AbortSignal): Promise<RoundOutcome>;
}

/**
 * An adapter the host installs under its strategy and agent, loaded only when a profile names it:
 * its packages are optional, and one not installed blocks only the rounds that need it.
 */
export interface AgentAdapterEntry {
  readonly strategy: StrategyName;
  readonly agent: AgentName;
  load(): Promise<AgentAdapter>;
}

/** How a task is decided between hand-out and performing: always handed out, or always performed. */
export type TaskPin = 'handOut' | 'perform';

/**
 * The profiles a run performs its agent tasks with: one by default, and others by the hint a task
 * gives, over the host's mapping of hints.
 */
export interface ProfileChoice {
  readonly profile: ProfileName;
  readonly byHint: Readonly<Record<string, ProfileName>>;
}
