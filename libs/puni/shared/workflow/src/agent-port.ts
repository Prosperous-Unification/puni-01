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
import { PuniKeyEmpty } from './failures';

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

export const defaultPermissions: PuniAgentPermissions = {
  subscriptionLogin: 'allowed',
  push: 'allowed',
  pullRequest: 'allowed',
  tools: { read: 'allowed', edit: 'allowed', execute: 'allowed', fetch: 'allowed' },
};

export const defaultLimits: PuniRoundLimits = { refusals: 3, roundTimeoutMs: 30 * 60 * 1000 };

function isNonEmpty(value: unknown): value is string {
  return typeof value === 'string' && value !== '';
}

export function isProfileName(value: unknown): value is PuniProfileName {
  return isNonEmpty(value);
}

export function isProfileHint(value: unknown): value is PuniProfileHint {
  return isNonEmpty(value);
}

export function isLoginName(value: unknown): value is PuniLoginName {
  return isNonEmpty(value);
}

export function isCloudName(value: unknown): value is PuniCloudName {
  return isNonEmpty(value);
}

export function isExecutionKey(value: unknown): value is PuniExecutionKey {
  return isNonEmpty(value);
}

function isConversationId(value: unknown): value is PuniConversationId {
  return isNonEmpty(value);
}

export function conversationOpenedBy(key: PuniExecutionKey): PuniConversationId {
  const id: string = key;
  if (!isConversationId(id)) throw new PuniKeyEmpty({ details: { kind: 'an execution key' } });
  return id;
}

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

export function isImpediment(value: unknown): value is PuniRoundImpediment {
  return (
    typeof value === 'object' &&
    value !== null &&
    'kind' in value &&
    typeof value.kind === 'string' &&
    impedimentKinds.has(value.kind)
  );
}
