import {
  type PuniApiAgentName,
  apiAgentNames,
  createApiChatAgent,
} from '@puni-monorepo/shared-adapters/api-agents';
import type {
  PuniAdapterRoundRequest,
  PuniConversationId,
  PuniExecutionKey,
} from '@puni-monorepo/shared-workflow';

/** The API agents of a cloud, whose requests are built and never sent. */
export const cloudAgents = ['bedrock', 'vertex'] as const;
/** The API agents whose requests a test can read. */
export const httpAgents = apiAgentNames.filter(
  (agent) => agent !== 'bedrock' && agent !== 'vertex',
);

/** The secret the fake rounds are given, in a form no check takes for a real one. */
const credential = { source: 'secret', ref: { provider: 'env', path: 'KEY' }, use: 'apiKey' };

/**
 * Performs one round of `agent` with `replySchema`, and answers its outcome and every body it sent.
 * A cloud's round is stopped once its request is built, so none is sent.
 */
export async function performApiRound(
  agent: PuniApiAgentName,
  replySchema: Readonly<Record<string, unknown>>,
) {
  const sent: string[] = [];
  const stop = new AbortController();
  const fetcher = async (input: string | URL | Request, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input.toString(), init);
    sent.push(await request.text());
    return new Response('{}', { status: 400, headers: { 'content-type': 'application/json' } });
  };
  const cloud = { bedrock: 'aws', vertex: 'gcp' }[agent as string];
  const round = {
    profile: {
      name: 'api',
      agent: { strategy: 'api', agent },
      model: { model: 'gemini-test' },
      credential: cloud === undefined ? credential : { source: 'cloudIdentity', cloud },
      endpoint:
        agent === 'openaiCompatible'
          ? { kind: 'gateway', baseUrl: 'http://gateway.test/v1' }
          : { kind: 'vendor' },
      permissions: {
        subscriptionLogin: 'forbidden',
        push: 'forbidden',
        pullRequest: 'forbidden',
        tools: { read: 'allowed', edit: 'forbidden', execute: 'forbidden', fetch: 'forbidden' },
      },
      limits: { refusals: 3, roundTimeoutMs: 1000 },
    },
    session: {},
    telemetry: { kind: 'off' },
    executionKey: 'k' as PuniExecutionKey,
    conversation: { kind: 'opening', id: 'c' as PuniConversationId },
    ask: { kind: 'task' },
    task: 'ask',
    instructions: 'Ask.',
    input: {},
    replySchema,
    workspace: { kind: 'workspace', directory: '/', environment: {} },
    ambient: { AWS_REGION: 'eu-west-1', AWS_ACCESS_KEY_ID: 'a', AWS_SECRET_ACCESS_KEY: 'a' },
    credential: () => {
      if (cloud !== undefined) stop.abort();
      return Promise.resolve('a-word');
    },
    reportProgress: () => undefined,
    rememberSession: () => Promise.resolve(),
    rememberProcess: () => Promise.resolve(),
  } as unknown as PuniAdapterRoundRequest<{ strategy: 'api'; agent: PuniApiAgentName }>;
  const adapter = createApiChatAgent(agent, {
    fetch: Object.assign(fetcher, { preconnect: () => undefined }),
  });
  return { outcome: await adapter.performRound(round, stop.signal), sent };
}
