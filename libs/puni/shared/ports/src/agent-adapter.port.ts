import type { PuniValueOrProblem } from '@puni-monorepo/shared-failures';
import type { PuniSecretRef } from './secret-store.port';
import type { PuniProcessWorkspace, PuniSandboxKind } from './run-sandboxes.port';

type Branded<Brand extends string> = string & { readonly [brand in `puni${Brand}`]: true };

type PuniStrategyName = string;
export type PuniAgentName = string;
type PuniModelId = string;
type PuniEffortId = string;
export type PuniCloudName = string;
export type PuniLoginName = string;
export type PuniProfileName = Branded<'ProfileName'>;
export type PuniProfileHint = Branded<'ProfileHint'>;
export type PuniExecutionKey = Branded<'ExecutionKey'>;
export type PuniConversationId = Branded<'ConversationId'>;
export type PuniSessionHandle = Branded<'SessionHandle'>;

export interface PuniAgentSpec {
  readonly strategy: PuniStrategyName;
  readonly agent: PuniAgentName;
}

interface PuniModelChoice {
  readonly model: PuniModelId;
  readonly effort?: PuniEffortId | undefined;
}

export type PuniSecretUse = 'apiKey' | 'subscriptionToken' | 'bearerToken';

export type PuniCredentialSource =
  | { readonly source: 'hostLogin'; readonly login?: PuniLoginName | undefined }
  | { readonly source: 'secret'; readonly ref: PuniSecretRef; readonly use: PuniSecretUse }
  | { readonly source: 'cloudIdentity'; readonly cloud: PuniCloudName };

export type PuniAgentEndpoint =
  { readonly kind: 'vendor' } | { readonly kind: 'gateway'; readonly baseUrl: string };

export type PuniPermissionSetting = 'allowed' | 'forbidden';

export interface PuniToolPermissions {
  readonly read: PuniPermissionSetting;
  readonly edit: PuniPermissionSetting;
  readonly execute: PuniPermissionSetting;
  readonly fetch: PuniPermissionSetting;
}

export interface PuniAgentPermissions {
  readonly subscriptionLogin: PuniPermissionSetting;
  readonly push: PuniPermissionSetting;
  readonly pullRequest: PuniPermissionSetting;
  readonly tools: PuniToolPermissions;
}

type PuniAgentPermissionName = Exclude<keyof PuniAgentPermissions, 'tools'>;

export interface PuniRoundLimits {
  readonly refusals: number;
  readonly roundTimeoutMs: number;
}

export interface PuniAgentProfile<Spec extends PuniAgentSpec = PuniAgentSpec> {
  readonly name: PuniProfileName;
  readonly agent: Spec;
  readonly model: PuniModelChoice;
  readonly credential: PuniCredentialSource;
  readonly endpoint: PuniAgentEndpoint;
  readonly permissions: PuniAgentPermissions;
  readonly limits: PuniRoundLimits;
}

/** `account` is `sha256:` and 16 hex digits of the lower-cased address's hash, never the address. */
export interface PuniObservedLogin {
  readonly billing: 'subscription' | 'metered' | 'unknown';
  readonly method: string;
  readonly account?: string | undefined;
}

export type PuniRoundImpediment =
  | {
      readonly kind: 'adapter';
      readonly strategy: string;
      readonly agent: string;
      /** Why the installed adapter did not load; absent when none is installed. */
      readonly problem?: string;
      readonly lacks?: 'confines';
    }
  | { readonly kind: 'agentCommand'; readonly command: string }
  | {
      readonly kind: 'login';
      readonly expected: string;
      readonly found: string | undefined;
      readonly how: string;
    }
  | { readonly kind: 'secret'; readonly ref: PuniSecretRef; readonly problem: string }
  | { readonly kind: 'permission'; readonly permission: PuniAgentPermissionName }
  | { readonly kind: 'quota'; readonly resetsAt?: string | undefined }
  | { readonly kind: 'profile'; readonly task: string; readonly problem: string }
  | { readonly kind: 'host'; readonly host: string };

export interface PuniRoundReceipt {
  readonly model: string;
  readonly login: PuniObservedLogin;
  readonly usage?:
    | {
        readonly inputTokens?: number | undefined;
        readonly outputTokens?: number | undefined;
        readonly costUsd?: number | undefined;
      }
    | undefined;
}

export type PuniAgentConversation =
  | { readonly kind: 'opening'; readonly id: PuniConversationId }
  | {
      readonly kind: 'continuing';
      readonly id: PuniConversationId;
      readonly session: PuniSessionHandle;
    };

export type PuniRoundAsk =
  | { readonly kind: 'task' }
  | { readonly kind: 'refusal'; readonly reason: string; readonly reply?: string | undefined }
  | { readonly kind: 'unfinished' };

export interface PuniRoundProgress {
  readonly kind: string;
  readonly text?: string | undefined;
}

export type PuniJsonSchema = Readonly<Record<string, unknown>>;

/** Given the agent as `OTEL_RESOURCE_ATTRIBUTES` and `x-puni-*` headers; what a run lacks is left out. */
export type PuniSessionAttributes = Readonly<Record<string, string>>;

export type PuniRoundTelemetry =
  | { readonly kind: 'off' }
  | { readonly kind: 'on'; readonly endpoint: string; readonly traceparent: string };

/** One round an adapter performs. With `confine` set to `toWorkspace`, as for a prove round that works in its visit's scratch, an adapter that starts a process starts it under bubblewrap, writable only in `workspace.directory` behind a private /tmp (the adapters' `confinedCommand`), and blocks the round naming `bwrap` on a host without it; the process still reads the host and shares its network. A round without `confine` starts its agent unconfined. */
export interface PuniAdapterRoundRequest<Spec extends PuniAgentSpec = PuniAgentSpec> {
  readonly confine?: 'toWorkspace' | undefined;
  readonly profile: PuniAgentProfile<Spec>;
  readonly session: PuniSessionAttributes;
  readonly telemetry: PuniRoundTelemetry;
  readonly executionKey: PuniExecutionKey;
  readonly conversation: PuniAgentConversation;
  readonly ask: PuniRoundAsk;
  readonly task: string;
  readonly instructions: string;
  readonly input: unknown;
  readonly replySchema: PuniJsonSchema;
  readonly workspace: PuniProcessWorkspace & { readonly kind: PuniSandboxKind };
  readonly ambient: Readonly<Record<string, string>>;
  credential(): Promise<string | undefined>;
  reportProgress(progress: PuniRoundProgress): void;
  rememberSession(session: PuniSessionHandle): Promise<void>;
  rememberProcess(pid: number): Promise<void>;
}

export type PuniAdapterRoundOutcome =
  | { readonly kind: 'replied'; readonly reply: unknown; readonly receipt: PuniRoundReceipt }
  | { readonly kind: 'unreadable'; readonly text: string; readonly receipt: PuniRoundReceipt }
  | {
      readonly kind: 'blocked';
      readonly by: PuniRoundImpediment;
      readonly receipt?: PuniRoundReceipt | undefined;
    }
  | {
      readonly kind: 'failed';
      readonly reason: string;
      readonly receipt?: PuniRoundReceipt | undefined;
    }
  | { readonly kind: 'unsupported'; readonly what: 'replySchema'; readonly reason: string }
  | { readonly kind: 'timedOut'; readonly afterMs: number }
  | { readonly kind: 'cancelled' };

type PuniAgentContinuation = 'chosenId' | 'reportedId' | 'none';

/** Reads no secret to observe a login; its agent's environment is an allow-list (`ambientNames`). One that declares `confines` starts its agent as a process, confined when a round asks (`confine` on {@link PuniAdapterRoundRequest}), so its edits and commands stay in the round's workspace; a round under the prove hint, which writes and runs a test, is blocked naming the adapter's strategy and agent before it is performed when its adapter does not, as the API chat adapter, whose round is one in-process model call, does not. */
export interface PuniAgentAdapter<Spec extends PuniAgentSpec = PuniAgentSpec> {
  readonly strategy: PuniStrategyName;
  readonly agent: PuniAgentName;
  readonly confines?: true;
  readonly continuation: PuniAgentContinuation;
  readSpec(value: unknown): PuniValueOrProblem<Spec>;
  readModel(value: unknown): PuniValueOrProblem<PuniModelChoice>;
  readPermissions(tools: PuniToolPermissions): PuniValueOrProblem<PuniToolPermissions>;
  ambientNames(profile: PuniAgentProfile<Spec>): readonly string[];
  observeLogin(
    profile: PuniAgentProfile<Spec>,
    ambient: Readonly<Record<string, string>>,
  ): Promise<
    | { readonly kind: 'observed'; readonly login: PuniObservedLogin }
    | { readonly kind: 'blocked'; readonly by: PuniRoundImpediment }
  >;
  performRound(
    round: PuniAdapterRoundRequest<Spec>,
    signal: AbortSignal,
  ): Promise<PuniAdapterRoundOutcome>;
}

/** Loaded only when a profile names it: one not installed blocks only the rounds that need it. */
export interface PuniAgentAdapterEntry {
  readonly strategy: PuniStrategyName;
  readonly agent: PuniAgentName;
  load(): Promise<PuniAgentAdapter>;
}

export type PuniTaskPin = 'handOut' | 'perform';

export interface PuniProfileChoice {
  readonly profile: PuniProfileName;
  readonly byHint: Readonly<Record<string, PuniProfileName>>;
}
