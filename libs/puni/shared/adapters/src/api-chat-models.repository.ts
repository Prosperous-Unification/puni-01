import Anthropic, { type ClientOptions } from '@anthropic-ai/sdk';
import { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime';
import { ChatAnthropic } from '@langchain/anthropic';
import { ChatBedrockConverse } from '@langchain/aws';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { ChatVertexAI } from '@langchain/google-vertexai';
import { ChatOpenAI } from '@langchain/openai';
import type { PuniAgentProfile, PuniRoundImpediment } from '@puni-monorepo/shared-ports';

/** The providers the API strategy reaches, each an agent of strategy `api`. */
export const apiAgentNames = [
  'anthropic',
  'openai',
  'bedrock',
  'vertex',
  'openaiCompatible',
] as const;

/** A provider the API strategy reaches: Anthropic, OpenAI, Bedrock, Vertex, or an OpenAI-compatible gateway. */
export type PuniApiAgentName = (typeof apiAgentNames)[number];

/** The effort levels Anthropic's messages API takes in `output_config.effort`. */
export const anthropicEfforts = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

/** Whether `effort` is one of {@link anthropicEfforts}. */
export function isAnthropicEffort(effort: string): effort is (typeof anthropicEfforts)[number] {
  return (anthropicEfforts as readonly string[]).includes(effort);
}

/** How an API adapter reaches its provider: `fetch`, the global one unless given, for the HTTP providers. */
export interface PuniApiTransport {
  readonly fetch?: typeof fetch | undefined;
}

/** The URLs Anthropic and OpenAI serve their APIs at, used unless a profile names a gateway. */
const vendorUrls: ReadonlyMap<PuniApiAgentName, string> = new Map([
  ['anthropic', 'https://api.anthropic.com'],
  ['openai', 'https://api.openai.com/v1'],
]);

/** The cloud whose identity each cloud provider performs on; the others perform on a secret. */
const cloudOf: ReadonlyMap<PuniApiAgentName, string> = new Map([
  ['bedrock', 'aws'],
  ['vertex', 'gcp'],
]);

/** The ambient variable an AWS region is read from, first found. */
const regionVariables = ['AWS_REGION', 'AWS_DEFAULT_REGION'];

/** Every host variable a chat model of an API provider is made from. */
export const apiAmbientNames: readonly string[] = [
  ...regionVariables,
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_SESSION_TOKEN',
  'GOOGLE_CLOUD_LOCATION',
  'CLOUD_ML_REGION',
  'GOOGLE_CLOUD_PROJECT',
  'GOOGLE_APPLICATION_CREDENTIALS',
];

/** The AWS region of `ambient`, or `undefined` when it names none. */
function awsRegion(ambient: Readonly<Record<string, string>>): string | undefined {
  return regionVariables.map((name) => ambient[name]).find((value) => value !== undefined);
}

/**
 * What keeps `profile` from performing on `agent`, found without reading a secret: a host login,
 * which no API provider has; a secret for a cloud provider or a cloud identity for the others; a
 * subscription token; or, for Bedrock, a host naming no AWS region.
 */
export function credentialImpediment(
  agent: PuniApiAgentName,
  profile: PuniAgentProfile,
  ambient: Readonly<Record<string, string>>,
): PuniRoundImpediment | undefined {
  const { credential } = profile;
  const cloud = cloudOf.get(agent);
  const found = credential.source === 'secret' ? credential.use : credential.source;
  const expected =
    cloud === undefined
      ? `a secret used as apiKey or bearerToken for api ${agent}`
      : `the host's ${cloud} identity for api ${agent}`;
  const how =
    cloud === undefined
      ? 'an API profile needs a secret or a cloud identity: give it credential {"source":"secret","ref":…,"use":"apiKey"}'
      : `an API profile needs a secret or a cloud identity: give it credential {"source":"cloudIdentity","cloud":"${cloud}"}`;
  if (cloud === undefined) {
    if (credential.source === 'secret' && credential.use !== 'subscriptionToken') return undefined;
    return { kind: 'login', expected, found, how };
  }
  if (credential.source !== 'cloudIdentity' || credential.cloud !== cloud) {
    return {
      kind: 'login',
      expected,
      found: credential.source === 'cloudIdentity' ? credential.cloud : found,
      how,
    };
  }
  if (agent === 'bedrock' && awsRegion(ambient) === undefined) {
    return {
      kind: 'login',
      expected: 'an AWS region',
      found: undefined,
      how: 'set AWS_REGION on this host',
    };
  }
  return undefined;
}

/** What a chat model for a round is built from. */
export interface PuniChatModelSettings {
  readonly profile: PuniAgentProfile;
  /** The profile's secret, resolved for the round, `undefined` on a cloud identity. */
  readonly secret: string | undefined;
  readonly ambient: Readonly<Record<string, string>>;
  readonly transport: PuniApiTransport;
  /**
   * Headers added to every request, so a gateway logs the run each call was for. Anthropic and
   * OpenAI-style providers send them; Bedrock and Vertex sign their requests and send none.
   */
  readonly headers: Readonly<Record<string, string>>;
}

/**
 * The secret `settings` holds, which a provider performing on a secret cannot do without. Its
 * absence is a fault of the caller, which resolves the profile's secret before building.
 */
function secretOf(settings: PuniChatModelSettings): string {
  if (settings.secret === undefined)
    throw new Error('the round resolved no secret for its profile');
  return settings.secret;
}

/** The base URL `settings` sends requests to: the profile's gateway, or `vendor`. */
function baseUrlOf(settings: PuniChatModelSettings, vendor: string | undefined): string {
  const { endpoint } = settings.profile;
  if (endpoint.kind === 'gateway') return endpoint.baseUrl;
  if (vendor === undefined)
    throw new Error('an openaiCompatible profile names no gateway endpoint');
  return vendor;
}

/** Ambient variables as a record, only those `names` lists and `ambient` sets. */
function picked(
  ambient: Readonly<Record<string, string>>,
  names: readonly (readonly [string, string])[],
): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const [field, variable] of names) {
    const value = ambient[variable];
    if (value !== undefined) kept[field] = value;
  }
  return kept;
}

/**
 * The chat model a round on `agent` performs with. Every value a provider package would otherwise
 * read from this process's variables is given: the key, the base URL, the region, so the
 * profile's credential and endpoint are the ones used. A model retries nothing itself: a failed
 * round ends, and the run's next try is the retry. The effort, when the profile names one, goes
 * to Anthropic as `output_config.effort` and to OpenAI as `reasoning_effort`.
 */
export function chatModelOf(
  agent: PuniApiAgentName,
  settings: PuniChatModelSettings,
): BaseChatModel {
  const { profile, ambient, transport, headers } = settings;
  const { model, effort } = profile.model;
  const fetchOf = transport.fetch === undefined ? {} : { fetch: transport.fetch };
  switch (agent) {
    case 'anthropic': {
      const secret = secretOf(settings);
      const bearer =
        profile.credential.source === 'secret' && profile.credential.use === 'bearerToken';
      return new ChatAnthropic({
        model,
        maxRetries: 0,
        anthropicApiUrl: baseUrlOf(settings, vendorUrls.get(agent)),
        ...(bearer
          ? {
              createClient: (options: ClientOptions) =>
                new Anthropic({ ...options, apiKey: null, authToken: secret }),
            }
          : { apiKey: secret }),
        clientOptions: { ...fetchOf, defaultHeaders: { ...headers } },
        ...(effort !== undefined && isAnthropicEffort(effort) ? { outputConfig: { effort } } : {}),
      });
    }
    case 'openai':
    case 'openaiCompatible':
      return new ChatOpenAI({
        model,
        maxRetries: 0,
        apiKey: secretOf(settings),
        configuration: {
          baseURL: baseUrlOf(settings, vendorUrls.get(agent)),
          defaultHeaders: { ...headers },
          ...fetchOf,
        },
        ...(effort === undefined ? {} : { modelKwargs: { reasoning_effort: effort } }),
      });
    case 'bedrock': {
      const keys = picked(ambient, [
        ['accessKeyId', 'AWS_ACCESS_KEY_ID'],
        ['secretAccessKey', 'AWS_SECRET_ACCESS_KEY'],
        ['sessionToken', 'AWS_SESSION_TOKEN'],
      ]);
      const { accessKeyId, secretAccessKey, sessionToken } = keys;
      const region = awsRegion(ambient);
      const client = new BedrockRuntimeClient({
        maxAttempts: 1,
        ...(region === undefined ? {} : { region }),
        ...(accessKeyId === undefined || secretAccessKey === undefined
          ? {}
          : {
              credentials: {
                accessKeyId,
                secretAccessKey,
                ...(sessionToken === undefined ? {} : { sessionToken }),
              },
            }),
        ...(profile.endpoint.kind === 'gateway' ? { endpoint: profile.endpoint.baseUrl } : {}),
      });
      return new ChatBedrockConverse({
        model,
        client,
        ...(region === undefined ? {} : { region }),
      });
    }
    case 'vertex': {
      const location =
        ambient['GOOGLE_CLOUD_LOCATION'] ?? ambient['CLOUD_ML_REGION'] ?? 'us-central1';
      return new ChatVertexAI({
        model,
        maxRetries: 0,
        location,
        // An empty key keeps the package from reading GOOGLE_API_KEY: Vertex runs on the host's
        // application default credentials.
        apiKey: '',
        authOptions: picked(ambient, [
          ['projectId', 'GOOGLE_CLOUD_PROJECT'],
          ['keyFilename', 'GOOGLE_APPLICATION_CREDENTIALS'],
        ]),
        ...(profile.endpoint.kind === 'gateway' ? { endpoint: profile.endpoint.baseUrl } : {}),
      });
    }
  }
}
