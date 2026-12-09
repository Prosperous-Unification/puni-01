import Anthropic, { type ClientOptions } from '@anthropic-ai/sdk';
import { BedrockRuntimeClient } from '@aws-sdk/client-bedrock-runtime';
import { ChatAnthropic } from '@langchain/anthropic';
import { ChatBedrockConverse } from '@langchain/aws';
import type { BaseChatModel } from '@langchain/core/language_models/chat_models';
import { ChatVertexAI } from '@langchain/google-vertexai';
import { ChatOpenAI } from '@langchain/openai';
import type { PuniAgentProfile, PuniRoundImpediment } from '@puni-monorepo/shared-ports';
import { PuniProfileUnusable } from './failures';

export const apiAgentNames = [
  'anthropic',
  'openai',
  'bedrock',
  'vertex',
  'openaiCompatible',
] as const;

export type PuniApiAgentName = (typeof apiAgentNames)[number];

export const anthropicEfforts = ['low', 'medium', 'high', 'xhigh', 'max'] as const;

export function isAnthropicEffort(effort: string): effort is (typeof anthropicEfforts)[number] {
  return (anthropicEfforts as readonly string[]).includes(effort);
}

export interface PuniApiTransport {
  readonly fetch?: typeof fetch | undefined;
}

const vendorUrls: ReadonlyMap<PuniApiAgentName, string> = new Map([
  ['anthropic', 'https://api.anthropic.com'],
  ['openai', 'https://api.openai.com/v1'],
]);

const cloudOf: ReadonlyMap<PuniApiAgentName, string> = new Map([
  ['bedrock', 'aws'],
  ['vertex', 'gcp'],
]);

const regionVariables = ['AWS_REGION', 'AWS_DEFAULT_REGION'];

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

function awsRegion(ambient: Readonly<Record<string, string>>): string | undefined {
  return regionVariables.map((name) => ambient[name]).find((value) => value !== undefined);
}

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

export interface PuniChatModelSettings {
  readonly profile: PuniAgentProfile;
  readonly secret: string | undefined;
  readonly ambient: Readonly<Record<string, string>>;
  readonly transport: PuniApiTransport;
  /** Bedrock and Vertex sign their requests and send none. */
  readonly headers: Readonly<Record<string, string>>;
}

/** Its absence is the caller's fault: the caller resolves the profile's secret first. */
function secretOf(settings: PuniChatModelSettings): string {
  if (settings.secret === undefined)
    throw new PuniProfileUnusable({
      details: { reason: 'the round resolved no secret for its profile' },
    });
  return settings.secret;
}

function baseUrlOf(settings: PuniChatModelSettings, vendor: string | undefined): string {
  const { endpoint } = settings.profile;
  if (endpoint.kind === 'gateway') return endpoint.baseUrl;
  if (vendor === undefined)
    throw new PuniProfileUnusable({
      details: { reason: 'an openaiCompatible profile names no gateway endpoint' },
    });
  return vendor;
}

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

/** Every value a provider package would read from the environment is given; nothing retries. */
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
