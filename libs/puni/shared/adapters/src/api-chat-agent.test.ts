import { describe, expect, test } from 'bun:test';
import { tmpdir } from 'node:os';
import type {
  PuniAgentProfile,
  PuniAdapterRoundRequest,
  PuniConversationId,
  PuniExecutionKey,
} from '@puni-monorepo/shared-ports';
import {
  type PuniApiChatAgentSpec,
  apiMessages,
  createApiChatAgent,
} from './api-chat-agent.repository';
import { type PuniApiAgentName, chatModelOf } from './api-chat-models.repository';

/** The secret the tests give a profile, which no outcome may carry. */
const secretValue = ['sk', 'test', 'not', 'real', '1234'].join('-');

/** A request the fake transport was sent: its URL, headers and JSON body. */
interface Sent {
  readonly url: string;
  readonly headers: Headers;
  readonly body: Readonly<Record<string, unknown>>;
}

/**
 * A stand-in for `fetch` that answers every request with `status` and the JSON `answer`, or waits
 * until its request is aborted when `answer` is `hang`, and keeps what it was sent.
 */
function fakeFetch(status: number, answer: unknown) {
  const sent: Sent[] = [];
  const fetcher = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? input : new Request(input.toString(), init);
    const text = await request.text();
    const parsed: unknown = text === '' ? {} : JSON.parse(text);
    sent.push({
      url: request.url,
      headers: request.headers,
      body: typeof parsed === 'object' && parsed !== null ? { ...parsed } : {},
    });
    if (answer === 'hang') {
      return new Promise((_, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('the request was aborted', 'AbortError'));
        });
      });
    }
    return new Response(JSON.stringify(answer), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  };
  return { fetcher: Object.assign(fetcher, { preconnect: () => undefined }), sent };
}

/** An OpenAI chat completion whose message is `reply` as JSON. */
const completion = (reply: unknown) => ({
  id: 'chatcmpl-1',
  object: 'chat.completion',
  created: 0,
  model: 'gpt-test',
  choices: [
    {
      index: 0,
      message: { role: 'assistant', content: JSON.stringify(reply) },
      finish_reason: 'stop',
    },
  ],
  usage: { prompt_tokens: 12, completion_tokens: 7, total_tokens: 19 },
});

/** An Anthropic message that calls the reply tool with `reply`. */
const textMessage = (reply: unknown) => ({
  id: 'msg_1',
  type: 'message',
  role: 'assistant',
  model: 'claude-test',
  content: [{ type: 'text', text: JSON.stringify(reply) }],
  stop_reason: 'end_turn',
  usage: { input_tokens: 20, output_tokens: 9 },
});

const profileOf = (
  agent: PuniApiAgentName,
  credential: PuniAgentProfile['credential'] = {
    source: 'secret',
    ref: { provider: 'env', path: 'API_KEY' },
    use: 'apiKey',
  },
  endpoint: PuniAgentProfile['endpoint'] = { kind: 'vendor' },
) =>
  ({
    name: 'api',
    agent: { strategy: 'api', agent },
    model: { model: 'gpt-test' },
    credential,
    endpoint,
    permissions: {
      subscriptionLogin: 'forbidden',
      push: 'forbidden',
      pullRequest: 'forbidden',
      tools: { read: 'allowed', edit: 'allowed', execute: 'allowed', fetch: 'forbidden' },
    },
    limits: { refusals: 3, roundTimeoutMs: 60_000 },
  }) as unknown as PuniAgentProfile<PuniApiChatAgentSpec>;

const teaSchema = {
  type: 'object',
  properties: { tea: { type: 'string' }, note: { type: 'string' } },
  required: ['tea'],
  additionalProperties: false,
};

function roundOf(
  profile: PuniAgentProfile<PuniApiChatAgentSpec>,
  overrides: Partial<PuniAdapterRoundRequest<PuniApiChatAgentSpec>> = {},
) {
  const progress: unknown[] = [];
  const round: PuniAdapterRoundRequest<PuniApiChatAgentSpec> = {
    profile,
    session: {},
    telemetry: { kind: 'off' },
    executionKey: 'k-1' as PuniExecutionKey,
    conversation: { kind: 'opening', id: 'c-1' as PuniConversationId },
    ask: { kind: 'task' },
    task: 'choose',
    instructions: 'Choose a tea.',
    input: { mood: 'calm' },
    replySchema: teaSchema,
    workspace: { kind: 'workspace', directory: tmpdir(), environment: {} },
    ambient: { OPENAI_API_KEY: 'from-the-host', ANTHROPIC_API_KEY: 'from-the-host' },
    credential: () => Promise.resolve(secretValue),
    reportProgress: (event) => progress.push(event),
    rememberSession: () => Promise.resolve(),
    rememberProcess: () => Promise.resolve(),
    ...overrides,
  };
  return { round, progress };
}

const go = new AbortController().signal;

describe('[p20] the API chat-model agents', () => {
  test('its receipt names the model the provider says answered', async () => {
    const answered = { ...completion({ tea: 'sencha' }), model: 'gpt-test-2099-01-01' };
    const agent = createApiChatAgent('openai', { fetch: fakeFetch(200, answered).fetcher });

    const outcome = await agent.performRound(roundOf(profileOf('openai')).round, go);

    expect(outcome).toMatchObject({ receipt: { model: 'gpt-test-2099-01-01' } });
  });

  test('OpenAI holds the reply to a strict schema, strips its nulls, and reports usage', async () => {
    const transport = fakeFetch(200, completion({ tea: 'sencha', note: null }));
    const agent = createApiChatAgent('openai', { fetch: transport.fetcher });

    const outcome = await agent.performRound(roundOf(profileOf('openai')).round, go);

    expect(outcome).toEqual({
      kind: 'replied',
      reply: { tea: 'sencha' },
      receipt: {
        model: 'gpt-test',
        login: { billing: 'metered', method: 'apiKey' },
        usage: { inputTokens: 12, outputTokens: 7 },
      },
    });
    const [request] = transport.sent;
    expect(request?.url).toBe('https://api.openai.com/v1/chat/completions');
    expect(request?.headers.get('authorization')).toBe(`Bearer ${secretValue}`);
    expect(request?.body['response_format']).toEqual({
      type: 'json_schema',
      json_schema: {
        name: 'reply',
        strict: true,
        schema: {
          type: 'object',
          properties: { tea: { type: 'string' }, note: { type: ['string', 'null'] } },
          required: ['tea', 'note'],
          additionalProperties: false,
        },
      },
    });
    expect(request?.body['messages']).toEqual([
      { role: 'system', content: 'Choose a tea.' },
      {
        role: 'user',
        content: [
          {
            type: 'text',
            text: `The input:\n{\n  "mood": "calm"\n}\n\nAnswer with one JSON value that meets this schema:\n${JSON.stringify(teaSchema)}`,
          },
        ],
      },
    ]);
  });

  test("sends the round's run as x-puni headers to a gateway, and none to a vendor", async () => {
    const session = { 'puni.run.id': 'run-1', 'gen_ai.request.model': 'm 1' };
    const gateway = { kind: 'gateway', baseUrl: 'https://gateway.example.test' } as const;
    const sent = async (agent: 'openai' | 'anthropic', endpoint: PuniAgentProfile['endpoint']) => {
      const transport =
        agent === 'openai'
          ? fakeFetch(200, completion({ tea: 'sencha', note: null }))
          : fakeFetch(200, { content: [] });
      await createApiChatAgent(agent, { fetch: transport.fetcher }).performRound(
        roundOf(profileOf(agent, undefined, endpoint), { session }).round,
        go,
      );
      return transport.sent[0]?.headers;
    };

    for (const agent of ['openai', 'anthropic'] as const) {
      const toGateway = await sent(agent, gateway);
      expect(toGateway?.get('x-puni-run-id')).toBe('run-1');
      expect(toGateway?.get('x-puni-gen-ai-request-model')).toBe('m%201');
      expect((await sent(agent, { kind: 'vendor' }))?.get('x-puni-run-id')).toBeNull();
    }
  });

  test('an OpenAI-compatible gateway is the base URL, and a refusal follows in the user turn', async () => {
    const transport = fakeFetch(200, completion({ tea: 'oolong' }));
    const agent = createApiChatAgent('openaiCompatible', { fetch: transport.fetcher });
    const profile = profileOf(
      'openaiCompatible',
      { source: 'secret', ref: { provider: 'env', path: 'GATEWAY' }, use: 'bearerToken' },
      { kind: 'gateway', baseUrl: 'http://gateway.test/v1' },
    );

    const outcome = await agent.performRound(
      roundOf(profile, { ask: { kind: 'refusal', reason: 'coffee is not tea' } }).round,
      go,
    );

    expect(outcome).toMatchObject({ kind: 'replied', reply: { tea: 'oolong' } });
    const [request] = transport.sent;
    expect(request?.url).toBe('http://gateway.test/v1/chat/completions');
    expect(request?.headers.get('authorization')).toBe(`Bearer ${secretValue}`);
    expect(JSON.stringify(request?.body['messages'])).toContain(
      'Your last reply was refused: coffee is not tea',
    );
    const without = await agent.performRound(roundOf(profileOf('openaiCompatible')).round, go);
    expect(without).toMatchObject({ kind: 'failed' });
  });

  test('a refused reply the model gave goes back as its turn, the refusal as the next user turn', async () => {
    const transport = fakeFetch(200, completion({ tea: 'oolong' }));
    const agent = createApiChatAgent('openai', { fetch: transport.fetcher });
    const refused = JSON.stringify({ tea: 'espresso' });

    const outcome = await agent.performRound(
      roundOf(profileOf('openai'), {
        ask: { kind: 'refusal', reason: 'coffee is not tea', reply: refused },
      }).round,
      go,
    );

    expect(outcome).toMatchObject({ kind: 'replied', reply: { tea: 'oolong' } });
    const messages = transport.sent[0]?.body['messages'];
    expect(
      Array.isArray(messages)
        ? messages.map((message: { role: string }) => message.role)
        : messages,
    ).toEqual(['system', 'user', 'assistant', 'user']);
    expect(JSON.stringify(messages)).toContain(JSON.stringify(refused));
    expect(JSON.stringify(messages)).toContain('Your last reply was refused: coffee is not tea');
  });

  test('Anthropic passes the secret as its key or its token, to the gateway the profile names', async () => {
    const transport = fakeFetch(200, textMessage({ tea: 'darjeeling' }));
    const agent = createApiChatAgent('anthropic', { fetch: transport.fetcher });
    const effortful = profileOf('anthropic');

    const outcome = await agent.performRound(
      roundOf({ ...effortful, model: { model: 'gpt-test', effort: 'low' } }).round,
      go,
    );
    await agent.performRound(
      roundOf(
        profileOf(
          'anthropic',
          { source: 'secret', ref: { provider: 'env', path: 'TOKEN' }, use: 'bearerToken' },
          { kind: 'gateway', baseUrl: 'http://gateway.test' },
        ),
      ).round,
      go,
    );

    expect(outcome).toEqual({
      kind: 'replied',
      reply: { tea: 'darjeeling' },
      receipt: {
        model: 'claude-test',
        login: { billing: 'metered', method: 'apiKey' },
        usage: { inputTokens: 20, outputTokens: 9 },
      },
    });
    const [keyed, bearer] = transport.sent;
    expect(keyed?.url).toBe('https://api.anthropic.com/v1/messages');
    expect(keyed?.headers.get('authorization')).toBe(`Bearer ${secretValue}`);
    expect(keyed?.body['tool_choice']).toBeUndefined();
    expect(keyed?.body['output_config']).toMatchObject({
      effort: 'low',
      format: { type: 'json_schema', schema: { type: 'object' } },
    });
    expect(bearer?.body['output_config']).toMatchObject({ format: { type: 'json_schema' } });
    expect(bearer?.url).toBe('http://gateway.test/v1/messages');
    expect(bearer?.headers.get('authorization')).toBe(`Bearer ${secretValue}`);
    expect(bearer?.headers.get('x-api-key')).toBeNull();
  });

  test('refused credentials block the login, a rate limit the quota, and neither carries the secret', async () => {
    const refused = fakeFetch(401, {
      error: {
        message: `Incorrect API key provided: ${secretValue}`,
        type: 'invalid_request_error',
      },
    });
    const limited = fakeFetch(429, {
      error: { message: 'Rate limit reached', type: 'rate_limit_exceeded' },
    });
    const broken = fakeFetch(500, {
      error: { message: `the server broke near ${secretValue}`, type: 'server_error' },
    });
    const outcomes = await Promise.all(
      [refused, limited, broken].map(({ fetcher }) =>
        createApiChatAgent('openai', { fetch: fetcher }).performRound(
          roundOf(profileOf('openai')).round,
          go,
        ),
      ),
    );

    expect(outcomes[0]).toMatchObject({ kind: 'blocked', by: { kind: 'login' } });
    expect(outcomes[1]).toEqual({ kind: 'blocked', by: { kind: 'quota' } });
    expect(outcomes[2]).toMatchObject({ kind: 'failed' });
    expect(JSON.stringify(outcomes[2])).toContain('the server broke near [secret]');
    expect(JSON.stringify(outcomes)).not.toContain(secretValue);
  });

  test('a round its step stops is cancelled', async () => {
    const transport = fakeFetch(200, 'hang');
    const agent = createApiChatAgent('openai', { fetch: transport.fetcher });
    const controller = new AbortController();

    const outcome = agent.performRound(roundOf(profileOf('openai')).round, controller.signal);
    await Bun.sleep(100);
    controller.abort();

    expect(await outcome).toEqual({ kind: 'cancelled' });
    expect(transport.sent).toHaveLength(1);
  });

  test('a schema the provider cannot be held to is unsupported, and nothing is sent', async () => {
    const transport = fakeFetch(200, completion({}));
    const agent = createApiChatAgent('openai', { fetch: transport.fetcher });
    const open = { type: 'object', additionalProperties: { type: 'string' } };

    expect(
      await agent.performRound(roundOf(profileOf('openai'), { replySchema: open }).round, go),
    ).toEqual({
      kind: 'unsupported',
      what: 'replySchema',
      reason:
        'the reply schema is an object open to other properties (it does not say additionalProperties: false), which a strict schema cannot hold',
    });
    expect(
      await createApiChatAgent('anthropic', { fetch: transport.fetcher }).performRound(
        roundOf(profileOf('anthropic'), { replySchema: { type: 'array' } }).round,
        go,
      ),
    ).toMatchObject({ kind: 'unsupported', what: 'replySchema' });
    expect(transport.sent).toHaveLength(0);
  });

  test('observes a metered login without performing, and refuses a host login', async () => {
    const ambient = { AWS_REGION: 'eu-west-1' };
    const observe = (agent: PuniApiAgentName, credential: PuniAgentProfile['credential']) =>
      createApiChatAgent(agent).observeLogin(profileOf(agent, credential), ambient);

    expect(
      await observe('openai', {
        source: 'secret',
        ref: { provider: 'env', path: 'K' },
        use: 'bearerToken',
      }),
    ).toEqual({ kind: 'observed', login: { billing: 'metered', method: 'bearerToken' } });
    expect(await observe('bedrock', { source: 'cloudIdentity', cloud: 'aws' })).toEqual({
      kind: 'observed',
      login: { billing: 'metered', method: 'cloudIdentity' },
    });
    expect(await observe('anthropic', { source: 'hostLogin' })).toMatchObject({
      kind: 'blocked',
      by: { kind: 'login', found: 'hostLogin' },
    });
    const hostLogin = await observe('vertex', { source: 'hostLogin' });
    expect(JSON.stringify(hostLogin)).toContain(
      'an API profile needs a secret or a cloud identity',
    );
    expect(await observe('vertex', { source: 'cloudIdentity', cloud: 'aws' })).toMatchObject({
      kind: 'blocked',
      by: { kind: 'login', found: 'aws' },
    });
    expect(
      await observe('openai', {
        source: 'secret',
        ref: { provider: 'env', path: 'K' },
        use: 'subscriptionToken',
      }),
    ).toMatchObject({ kind: 'blocked', by: { kind: 'login', found: 'subscriptionToken' } });
    expect(
      await createApiChatAgent('bedrock').observeLogin(
        profileOf('bedrock', { source: 'cloudIdentity', cloud: 'aws' }),
        {},
      ),
    ).toMatchObject({ kind: 'blocked', by: { kind: 'login', expected: 'an AWS region' } });
  });

  test('reads its own spec and model, an effort only where the provider has one', () => {
    const openai = createApiChatAgent('openai');
    const bedrock = createApiChatAgent('bedrock');

    expect(openai.continuation).toBe('none');
    expect(openai.readSpec({ strategy: 'api', agent: 'openai' })).toEqual({
      value: { strategy: 'api', agent: 'openai' },
    });
    expect(openai.readSpec({ strategy: 'api', agent: 'anthropic' })).toEqual({
      problem: 'its agent is not api openai',
    });
    expect(openai.readModel({ model: 'gpt-test', effort: 'low' })).toEqual({
      value: { model: 'gpt-test', effort: 'low' },
    });
    expect(createApiChatAgent('anthropic').readModel({ model: 'm', effort: 'extreme' })).toEqual({
      problem: 'names the effort extreme; api anthropic takes low, medium, high, xhigh, max',
    });
    expect(bedrock.readModel({ model: 'm', effort: 'low' })).toEqual({
      problem: 'names an effort, which api bedrock takes none of',
    });
  });

  test("builds Bedrock and Vertex on the host's cloud identity, region and gateway", () => {
    const bedrock = chatModelOf('bedrock', {
      profile: profileOf('bedrock', { source: 'cloudIdentity', cloud: 'aws' }),
      secret: undefined,
      ambient: { AWS_REGION: 'eu-west-1' },
      transport: {},
      headers: {},
    });
    const vertex = chatModelOf('vertex', {
      profile: {
        ...profileOf(
          'vertex',
          { source: 'cloudIdentity', cloud: 'gcp' },
          { kind: 'gateway', baseUrl: 'https://vertex.gateway.test' },
        ),
        model: { model: 'gemini-test' },
      },
      secret: undefined,
      ambient: { GOOGLE_CLOUD_LOCATION: 'europe-west4' },
      transport: {},
      headers: {},
    });

    expect(bedrock).toMatchObject({ model: 'gpt-test', region: 'eu-west-1' });
    expect(vertex).toMatchObject({ model: 'gemini-test' });
    expect(JSON.stringify(vertex)).toContain('"location":"europe-west4"');
    expect(JSON.stringify(vertex)).toContain('"endpoint":"https://vertex.gateway.test"');
  });
});

describe('[p20] apiMessages', () => {
  const round = {
    ask: { kind: 'task' },
    instructions: 'Name a green tea.',
    input: {},
    replySchema: { type: 'object' },
  } as const;

  test("opens the system message with the repository's AGENTS.md, then the instructions", () => {
    expect(apiMessages(round, '# demo\n\nFail loudly.\n')[0]?.content).toBe(
      'The AGENTS.md of the repository you work in, which binds this task:\n\n# demo\n\nFail loudly.\n\nName a green tea.',
    );
  });

  test('without AGENTS.md the system message is the instructions alone', () => {
    expect(apiMessages(round)[0]?.content).toBe('Name a green tea.');
  });
});
