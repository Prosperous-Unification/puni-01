import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { AIMessage, type BaseMessage, HumanMessage, SystemMessage } from '@langchain/core/messages';
import type { Runnable } from '@langchain/core/runnables';
import type {
  PuniAgentAdapter,
  PuniAgentProfile,
  PuniAdapterRoundRequest,
  PuniAgentSpec,
  PuniRoundImpediment,
  PuniAdapterRoundOutcome,
  PuniRoundReceipt,
} from '@puni-monorepo/shared-ports';
import {
  afterRepositoryInstructions,
  isRecord,
  readRepositoryInstructions,
  sessionHeaders,
} from './agent-processes.repository';
import {
  anthropicEfforts,
  apiAmbientNames,
  type PuniApiAgentName,
  type PuniApiTransport,
  chatModelOf,
  credentialImpediment,
  isAnthropicEffort,
} from './api-chat-models.repository';
import { strictReplySchema, withoutStrictNulls } from './strict-schema';

// This file is the library's entry `@puni-monorepo/shared-adapters/api-agents`, apart from its
// index: the provider packages carry over a thousand declaration files, which only the composition
// root that installs these adapters should load, not every program importing the library.
export {
  type PuniApiAgentName,
  type PuniApiTransport,
  apiAgentNames,
} from './api-chat-models.repository';

export interface PuniApiChatAgentSpec extends PuniAgentSpec {
  readonly strategy: 'api';
  readonly agent: PuniApiAgentName;
}

const strictAgents: ReadonlySet<PuniApiAgentName> = new Set(['openai', 'openaiCompatible']);

/** Anthropic's newer models refuse a forced `tool_choice`. */
const nativeSchemaAgents: ReadonlySet<PuniApiAgentName> = new Set(['anthropic']);

const effortAgents: ReadonlySet<PuniApiAgentName> = new Set([
  'anthropic',
  'openai',
  'openaiCompatible',
]);

const replyName = 'reply';

const awsLoginErrors = new Set([
  'UnrecognizedClientException',
  'AccessDeniedException',
  'ExpiredTokenException',
  'InvalidSignatureException',
]);
const awsQuotaErrors = new Set(['ThrottlingException', 'ServiceQuotaExceededException']);

function statusOf(cause: unknown, depth = 0): number | undefined {
  if (!isRecord(cause) || depth > 4) return undefined;
  const candidates = [
    cause['status'],
    cause['statusCode'],
    isRecord(cause['response']) ? cause['response']['status'] : undefined,
    isRecord(cause['$metadata']) ? cause['$metadata']['httpStatusCode'] : undefined,
  ];
  const found = candidates.find((value) => typeof value === 'number');
  return typeof found === 'number' ? found : statusOf(cause['cause'], depth + 1);
}

function messageOf(cause: unknown, secret: string | undefined): string {
  const raw = cause instanceof Error ? cause.message : String(cause);
  const text = raw.split('\n\nTroubleshooting URL')[0] ?? raw;
  const scrubbed =
    secret === undefined || secret === '' ? text : text.split(secret).join('[secret]');
  return scrubbed.trim().slice(0, 500);
}

function erroredWith(
  agent: PuniApiAgentName,
  profile: PuniAgentProfile,
  cause: unknown,
  secret: string | undefined,
): PuniAdapterRoundOutcome {
  const status = statusOf(cause);
  const name = cause instanceof Error ? cause.name : '';
  const message = messageOf(cause, secret);
  if (status === 401 || status === 403 || awsLoginErrors.has(name)) {
    const { credential } = profile;
    return {
      kind: 'blocked',
      by: {
        kind: 'login',
        expected: `a credential api ${agent} accepts`,
        found:
          credential.source === 'secret'
            ? `${credential.use} ${credential.ref.provider}:${credential.ref.path}`
            : credential.source,
        how: `renew the credential the profile names; the provider answered: ${message}`,
      },
    };
  }
  if (status === 429 || awsQuotaErrors.has(name) || /insufficient_quota/u.test(message)) {
    return { kind: 'blocked', by: { kind: 'quota' } };
  }
  return { kind: 'failed', reason: `api ${agent}: ${message} (model ${profile.model.model})` };
}

/** Bedrock refuses two user turns in a row, so a handed-in refusal joins the first one. */
export function apiMessages(
  round: Pick<PuniAdapterRoundRequest, 'ask' | 'instructions' | 'input' | 'replySchema'>,
  agents?: string,
): BaseMessage[] {
  const task = `The input:\n${JSON.stringify(round.input, null, 2)}\n\nAnswer with one JSON value that meets this schema:\n${JSON.stringify(round.replySchema)}`;
  const system = new SystemMessage(afterRepositoryInstructions(round.instructions, agents));
  const user = (...texts: string[]) =>
    new HumanMessage({ content: texts.map((text) => ({ type: 'text' as const, text })) });
  if (round.ask.kind !== 'refusal') return [system, user(task)];
  const refusal = `Your last reply was refused: ${round.ask.reason}\n\nDo the task again and answer with one JSON value that meets the schema.`;
  if (round.ask.reply === undefined) return [system, user(task, refusal)];
  return [system, user(task), new AIMessage(round.ask.reply), user(refusal)];
}

function textOf(message: AIMessage): string {
  const call = message.tool_calls?.[0];
  return call === undefined ? message.text : JSON.stringify(call.args);
}

function receiptOf(profile: PuniAgentProfile, raw: unknown, method: string): PuniRoundReceipt {
  const usage = isRecord(raw) && isRecord(raw['usage_metadata']) ? raw['usage_metadata'] : {};
  const { input_tokens: inputTokens, output_tokens: outputTokens } = usage;
  const metadata =
    isRecord(raw) && isRecord(raw['response_metadata']) ? raw['response_metadata'] : {};
  const named = [metadata['model_name'], metadata['model']].find(
    (model): model is string => typeof model === 'string' && model !== '',
  );
  return {
    model: named ?? profile.model.model,
    login: { billing: 'metered', method },
    ...(typeof inputTokens === 'number' && typeof outputTokens === 'number'
      ? { usage: { inputTokens, outputTokens } }
      : {}),
  };
}

function isAborted(signal: AbortSignal): boolean {
  return signal.aborted;
}

function structuredOf(
  model: BaseChatModel,
  schema: Readonly<Record<string, unknown>>,
  holding: 'strict' | 'native' | 'toolCall',
): Runnable<BaseMessage[], { raw: BaseMessage; parsed: unknown }> | { readonly problem: string } {
  try {
    return model.withStructuredOutput(
      { ...schema },
      {
        name: replyName,
        includeRaw: true,
        ...(holding === 'strict' ? { method: 'jsonSchema', strict: true } : {}),
        ...(holding === 'native' ? { method: 'jsonSchema' } : {}),
      },
    );
  } catch (cause) {
    return { problem: cause instanceof Error ? cause.message : String(cause) };
  }
}

/** Telemetry is unused: the call runs in puni's own process, with no agent to tell. */
export function createApiChatAgent(
  agent: PuniApiAgentName,
  transport: PuniApiTransport = {},
): PuniAgentAdapter<PuniApiChatAgentSpec> {
  const method = (profile: PuniAgentProfile) =>
    profile.credential.source === 'secret' ? profile.credential.use : profile.credential.source;
  return {
    strategy: 'api',
    agent,
    continuation: 'none',
    readSpec(value) {
      if (!isRecord(value)) return { problem: 'its agent is not an object' };
      const { strategy } = value;
      if (strategy !== 'api' || value['agent'] !== agent) {
        return { problem: `its agent is not api ${agent}` };
      }
      const extra = Object.keys(value).find((key) => key !== 'strategy' && key !== 'agent');
      if (extra !== undefined) return { problem: `its agent api ${agent} takes no ${extra}` };
      return { value: { strategy, agent } };
    },
    readModel(value) {
      if (!isRecord(value) || typeof value['model'] !== 'string' || value['model'] === '') {
        return { problem: `names no model for api ${agent}` };
      }
      const { effort } = value;
      if (effort === undefined) return { value: { model: value['model'] } };
      if (!effortAgents.has(agent))
        return { problem: `names an effort, which api ${agent} takes none of` };
      if (typeof effort !== 'string' || effort === '') {
        return { problem: 'names an effort that is not a level, such as low or high' };
      }
      if (agent === 'anthropic' && !isAnthropicEffort(effort)) {
        return {
          problem: `names the effort ${effort}; api anthropic takes ${anthropicEfforts.join(', ')}`,
        };
      }
      return { value: { model: value['model'], effort } };
    },
    readPermissions: (tools) => ({ value: tools }),
    ambientNames: () => apiAmbientNames,
    observeLogin(profile, ambient) {
      const impediment: PuniRoundImpediment | undefined = credentialImpediment(
        agent,
        profile,
        ambient,
      );
      if (impediment !== undefined) return Promise.resolve({ kind: 'blocked', by: impediment });
      return Promise.resolve({
        kind: 'observed',
        login: { billing: 'metered', method: method(profile) },
      });
    },
    async performRound(round, signal) {
      if (signal.aborted) return { kind: 'cancelled' };
      const { profile } = round;
      const impediment = credentialImpediment(agent, profile, round.ambient);
      if (impediment !== undefined) return { kind: 'blocked', by: impediment };
      if (agent === 'openaiCompatible' && profile.endpoint.kind !== 'gateway') {
        return {
          kind: 'failed',
          reason: 'an api openaiCompatible profile needs endpoint {"kind":"gateway","baseUrl":…}',
        };
      }
      if (round.replySchema['type'] !== 'object' && !isRecord(round.replySchema['properties'])) {
        return {
          kind: 'unsupported',
          what: 'replySchema',
          reason: 'the reply schema is not an object',
        };
      }
      const strict = strictAgents.has(agent);
      const derived = strict ? strictReplySchema(round.replySchema) : { schema: round.replySchema };
      if ('problem' in derived) {
        return { kind: 'unsupported', what: 'replySchema', reason: derived.problem };
      }
      const secret = await round.credential();
      let structured;
      try {
        structured = structuredOf(
          chatModelOf(agent, {
            profile,
            secret,
            ambient: round.ambient,
            transport,
            headers: sessionHeaders(round.session, profile.endpoint),
          }),
          derived.schema,
          strict ? 'strict' : nativeSchemaAgents.has(agent) ? 'native' : 'toolCall',
        );
      } catch (cause) {
        return erroredWith(agent, profile, cause, secret);
      }
      if ('problem' in structured) {
        return { kind: 'unsupported', what: 'replySchema', reason: structured.problem };
      }
      let answered;
      try {
        answered = await structured.invoke(
          apiMessages(round, readRepositoryInstructions(round.workspace.directory)),
          {
            signal,
          },
        );
      } catch (cause) {
        if (isAborted(signal)) return { kind: 'cancelled' };
        return erroredWith(agent, profile, cause, secret);
      }
      const { raw, parsed } = answered;
      const receipt = receiptOf(profile, raw, method(profile));
      if (!isRecord(parsed)) {
        return { kind: 'unreadable', text: AIMessage.isInstance(raw) ? textOf(raw) : '', receipt };
      }
      const reply = strict ? withoutStrictNulls(parsed, round.replySchema) : parsed;
      return { kind: 'replied', reply, receipt };
    },
  };
}
