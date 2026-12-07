import type {
  PuniAgentPermissions,
  PuniCloudName,
  PuniConversationId,
  PuniExecutionKey,
  PuniRoundImpediment,
  PuniLoginName,
  PuniProfileHint,
  PuniProfileName,
  PuniRoundLimits,
} from './contract';

export type {
  PuniAgentAdapter,
  PuniAgentAdapterEntry,
  PuniAgentName,
  PuniAgentPermissions,
  PuniAgentProfile,
  PuniAdapterRoundRequest,
  PuniAgentSpec,
  PuniCloudName,
  PuniAgentContinuation,
  PuniAgentConversation,
  PuniConversationId,
  PuniCredentialSource,
  PuniEffortId,
  PuniAgentEndpoint,
  PuniExecutionKey,
  PuniRoundImpediment,
  PuniJsonSchema,
  PuniLoginName,
  PuniModelChoice,
  PuniModelId,
  PuniObservedLogin,
  PuniPermissionSetting,
  PuniAgentPermissionName,
  PuniProfileChoice,
  PuniProfileHint,
  PuniProfileName,
  PuniConfigReading,
  PuniRoundAsk,
  PuniRoundLimits,
  PuniAdapterRoundOutcome,
  PuniRoundProgress,
  PuniRoundReceipt,
  PuniRoundTelemetry,
  PuniSecretUse,
  PuniSessionAttributes,
  PuniSessionHandle,
  PuniStrategyName,
  PuniTaskPin,
  PuniToolPermissions,
} from './contract';

/** The permissions a profile has where it names none. */
export const defaultPermissions: PuniAgentPermissions = {
  subscriptionLogin: 'allowed',
  push: 'allowed',
  pullRequest: 'allowed',
  tools: { read: 'allowed', edit: 'allowed', execute: 'allowed', fetch: 'allowed' },
};

/** The limits a profile has where it names none. */
export const defaultLimits: PuniRoundLimits = { refusals: 3, roundTimeoutMs: 30 * 60 * 1000 };

/** Whether `value` is a name: a string that is not empty. */
function isNonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value !== '';
}

/** Whether `value` names a profile. */
export function isProfileName(value: unknown): value is PuniProfileName {
  return isNonEmpty(value);
}

/** Whether `value` is a task's profile hint. */
export function isProfileHint(value: unknown): value is PuniProfileHint {
  return isNonEmpty(value);
}

/** Whether `value` names a login of the host. */
export function isLoginName(value: unknown): value is PuniLoginName {
  return isNonEmpty(value);
}

/** Whether `value` names a cloud. */
export function isCloudName(value: unknown): value is PuniCloudName {
  return isNonEmpty(value);
}

/** Whether `value` is an execution key LangGraph gave a node. */
export function isExecutionKey(value: unknown): value is PuniExecutionKey {
  return isNonEmpty(value);
}

/** Whether `value` is the id of a conversation. */
function isConversationId(value: unknown): value is PuniConversationId {
  return isNonEmpty(value);
}

/** The conversation a round whose execution key is `key` opens: named after that key. */
export function conversationOpenedBy(key: PuniExecutionKey): PuniConversationId {
  const id: string = key;
  if (!isConversationId(id)) throw new Error('an execution key is never empty');
  return id;
}

/** The kinds of {@link PuniRoundImpediment}. */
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

/** Whether `value` is an {@link PuniRoundImpediment}, by its kind, as a record or a ticket keeps it. */
export function isImpediment(value: unknown): value is PuniRoundImpediment {
  return (
    typeof value === 'object' &&
    value !== null &&
    'kind' in value &&
    typeof value.kind === 'string' &&
    impedimentKinds.has(value.kind)
  );
}
