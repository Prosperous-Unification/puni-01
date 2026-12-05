import type {
  AgentPermissions,
  CloudName,
  ConversationId,
  ExecutionKey,
  Impediment,
  LoginName,
  ProfileHint,
  ProfileName,
  RoundLimits,
} from './contract';

export type {
  AgentAdapter,
  AgentAdapterEntry,
  AgentName,
  AgentPermissions,
  AgentProfile,
  AgentRound,
  AgentSpec,
  CloudName,
  Continuation,
  Conversation,
  ConversationId,
  CredentialSource,
  EffortId,
  Endpoint,
  ExecutionKey,
  Impediment,
  JsonSchema,
  LoginName,
  ModelChoice,
  ModelId,
  ObservedLogin,
  Permission,
  PermissionName,
  ProfileChoice,
  ProfileHint,
  ProfileName,
  Readable,
  RoundAsk,
  RoundLimits,
  RoundOutcome,
  RoundProgress,
  RoundReceipt,
  RoundTelemetry,
  SecretUse,
  SessionAttributes,
  SessionHandle,
  StrategyName,
  TaskPin,
  ToolPermissions,
} from './contract';

/** The permissions a profile has where it names none. */
export const defaultPermissions: AgentPermissions = {
  subscriptionLogin: 'allowed',
  push: 'allowed',
  pullRequest: 'allowed',
  tools: { read: 'allowed', edit: 'allowed', execute: 'allowed', fetch: 'allowed' },
};

/** The limits a profile has where it names none. */
export const defaultLimits: RoundLimits = { refusals: 3, roundTimeoutMs: 30 * 60 * 1000 };

/** Whether `value` is a name: a string that is not empty. */
function isNonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value !== '';
}

/** Whether `value` names a profile. */
export function isProfileName(value: unknown): value is ProfileName {
  return isNonEmpty(value);
}

/** Whether `value` is a task's profile hint. */
export function isProfileHint(value: unknown): value is ProfileHint {
  return isNonEmpty(value);
}

/** Whether `value` names a login of the host. */
export function isLoginName(value: unknown): value is LoginName {
  return isNonEmpty(value);
}

/** Whether `value` names a cloud. */
export function isCloudName(value: unknown): value is CloudName {
  return isNonEmpty(value);
}

/** Whether `value` is an execution key LangGraph gave a node. */
export function isExecutionKey(value: unknown): value is ExecutionKey {
  return isNonEmpty(value);
}

/** Whether `value` is the id of a conversation. */
function isConversationId(value: unknown): value is ConversationId {
  return isNonEmpty(value);
}

/** The conversation a round whose execution key is `key` opens: named after that key. */
export function conversationOpenedBy(key: ExecutionKey): ConversationId {
  const id: string = key;
  if (!isConversationId(id)) throw new Error('an execution key is never empty');
  return id;
}

/** The kinds of {@link Impediment}. */
const impedimentKinds: ReadonlySet<string> = new Set([
  'adapter',
  'agentCommand',
  'login',
  'secret',
  'permission',
  'quota',
  'profile',
  'host',
]);

/** Whether `value` is an {@link Impediment}, by its kind, as a record or a ticket keeps it. */
export function isImpediment(value: unknown): value is Impediment {
  return (
    typeof value === 'object' &&
    value !== null &&
    'kind' in value &&
    typeof value.kind === 'string' &&
    impedimentKinds.has(value.kind)
  );
}
