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
import { isRecord, sessionHeaders } from './agent-processes.repository';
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

/** A profile's agent on the API strategy: a provider's chat model, reached by `api` and its name. */
export interface PuniApiChatAgentSpec extends PuniAgentSpec {
  readonly strategy: 'api';
  readonly agent: PuniApiAgentName;
}

/** The providers whose structured output holds a reply to a strict schema derived from the task's. */
const strictAgents: ReadonlySet<PuniApiAgentName> = new Set(['openai', 'openaiCompatible']);

/**
 * The providers whose replies are held by their native JSON-schema output rather than a forced
 * tool call: Anthropic, whose newer models refuse a forced `tool_choice`.
 */
const nativeSchemaAgents: ReadonlySet<PuniApiAgentName> = new Set(['anthropic']);

/** The providers a profile may name an effort for. */
const effortAgents: ReadonlySet<PuniApiAgentName> = new Set([
  'anthropic',
  'openai',
  'openaiCompatible',
]);

/** The name the reply's structured output is given, as a tool or a response format. */
const replyName = 'reply';

/** Error names AWS gives a refused identity, and a throttled or exhausted quota. */
const awsLoginErrors = new Set([
  'UnrecognizedClientException',
  'AccessDeniedException',
  'ExpiredTokenException',
  'InvalidSignatureException',
]);
const awsQuotaErrors = new Set(['ThrottlingException', 'ServiceQuotaExceededException']);

/** The HTTP status `cause` carries, as a provider's SDK names it, looking through its causes. */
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

/** The message of `cause`, without LangChain's troubleshooting link and without `secret`. */
function messageOf(cause: unknown, secret: string | undefined): string {
  const raw = cause instanceof Error ? cause.message : String(cause);
  const text = raw.split('\n\nTroubleshooting URL')[0] ?? raw;
  const scrubbed =
    secret === undefined || secret === '' ? text : text.split(secret).join('[secret]');
  return scrubbed.trim().slice(0, 500);
}

/**
 * The outcome a provider's error `cause` ends a round with: refused credentials (401, 403) block
 * it on its login, a rate limit or an exhausted quota (429) on its quota, and anything else fails
 * it with the provider's message, which never carries the secret.
 */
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

/**
 * The messages of a round: the task's instructions as the system message, and one user turn
 * holding the input and the reply schema. When the last reply was refused, that reply follows as
 * the assistant's turn and the refusal as the next user turn, so the provider sees what it is
 * correcting; a refused reply puni did not perform (a handed-in one) is not the model's, and
 * its refusal stays in the first user turn as a second part, since Bedrock refuses two user turns
 * in a row. A round left unfinished is asked from the start: a provider call keeps nothing
 * between calls.
 */
export function apiMessages(
  round: Pick<PuniAdapterRoundRequest, 'ask' | 'instructions' | 'input' | 'replySchema'>,
): BaseMessage[] {
  const task = `The input:\n${JSON.stringify(round.input, null, 2)}\n\nAnswer with one JSON value that meets this schema:\n${JSON.stringify(round.replySchema)}`;
  const system = new SystemMessage(round.instructions);
  const user = (...texts: string[]) =>
    new HumanMessage({ content: texts.map((text) => ({ type: 'text' as const, text })) });
  if (round.ask.kind !== 'refusal') return [system, user(task)];
  const refusal = `Your last reply was refused: ${round.ask.reason}\n\nDo the task again and answer with one JSON value that meets the schema.`;
  if (round.ask.reply === undefined) return [system, user(task, refusal)];
  return [system, user(task), new AIMessage(round.ask.reply), user(refusal)];
}

/** The text of a reply message no reply could be read from, its tool call's arguments if it made one. */
function textOf(message: AIMessage): string {
  const call = message.tool_calls?.[0];
  return call === undefined ? message.text : JSON.stringify(call.args);
}

/**
 * The receipt of a round on `profile` that answered `raw`, with the model and the tokens the
 * provider reported: the model as its response names it (`model_name` or `model` of LangChain's
 * response metadata), else the profile's.
 */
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

/** Whether `signal` has stopped the round, read when asked, not when the round began. */
function stopped(signal: AbortSignal): boolean {
  return signal.aborted;
}

/**
 * The structured runnable of `model` for `schema`, or why the provider cannot hold a reply to it:
 * `strict` holds it to a strict JSON schema, `native` to the provider's own JSON-schema output,
 * and otherwise a forced tool call carries it.
 */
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

/**
 * The {@link PuniAgentAdapter} of a provider's chat model reached through its API with LangChain:
 * `api/anthropic`, `api/openai`, `api/bedrock`, `api/vertex` or `api/openaiCompatible`. A round is
 * one call, its reply held to the task's schema with `withStructuredOutput`: for Anthropic, by its
 * native JSON-schema output; for OpenAI and an OpenAI-compatible gateway, to the strict form of it, the nulls of omitted properties removed
 * from the reply. The model has no tools and keeps no session (`continuation: 'none'`), so it
 * ignores the run's workspace. Anthropic and OpenAI perform on a secret, Bedrock on the host's AWS
 * identity and Vertex on its Google Cloud one; a gateway endpoint is the model's base URL, and an
 * OpenAI-compatible profile needs one. `transport` replaces the global `fetch` of the HTTP providers.
 * A round's telemetry is not used: the call runs inside puni's own process, which starts no agent
 * that could be told where to send its telemetry.
 */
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
        answered = await structured.invoke(apiMessages(round), { signal });
      } catch (cause) {
        if (stopped(signal)) return { kind: 'cancelled' };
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
