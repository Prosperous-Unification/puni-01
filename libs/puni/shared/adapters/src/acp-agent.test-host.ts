import { appendFileSync } from 'node:fs';
import { Readable, Writable } from 'node:stream';
import {
  agent,
  methods,
  ndJsonStream,
  RequestError,
  type SessionConfigOption,
  type ToolKind,
} from '@agentclientprotocol/sdk';

/**
 * A stand-in ACP agent over stdio for the ACP client's tests. `argv[2]` is the file it logs each
 * call to as a JSON line, `argv[3]` how it behaves: `reply` (a fenced JSON reply), `text` (no
 * JSON), `permission` (asks for `argv[4]`'s comma-separated tool kinds first), `slow` (streams
 * until cancelled), `authNew` and `authPrompt` (no login at session/new or at prompt), `load`
 * (advertises session/load), `unasked` (completes a tool call of each of `argv[4]`'s kinds without
 * asking, as codex-acp's default mode edits), `stopOnDenial` (asks for an edit offering no
 * decline, and ends its turn cancelled when refused, as codex-acp does), `wanderOnDenial` (asks
 * for an edit and, refused, streams until cancelled, as Gemini CLI searches for a way around a
 * denial), `resolves` (answers a model it is set to with the full id it stands for, as an agent
 * resolving an alias does), `legacy` (offers its
 * models and modes outside config options, set by session/set_model and session/set_mode, as
 * Gemini CLI does). Like codex-acp, it does not exit when its input closes.
 */
const [logPath = '', behaviour = 'reply', kinds = ''] = process.argv.slice(2);
const log = (entry: unknown) => {
  appendFileSync(logPath, `${JSON.stringify(entry)}\n`);
};
const select = (id: string, category: string, current: string, values: string[]) =>
  ({
    type: 'select',
    id,
    name: id,
    category,
    currentValue: current,
    options: values.map((value) => ({ value, name: value })),
  }) satisfies SessionConfigOption;
const current = { model: 'default', effort: 'default', mode: 'auto' };
const configOptions = () => [
  select('model', 'model', current.model, ['default', 'haiku', 'sonnet']),
  select('effort', 'thought_level', current.effort, ['default', 'low', 'high']),
  select('mode', 'mode', current.mode, ['auto', 'default']),
];
const cancelled = Promise.withResolvers<undefined>();
const authRequired = () => new RequestError(-32000, 'Authentication required');

log({
  env: Object.keys(process.env).filter((name) => /SECRET|PUNI_PUSH|OTEL_|TRACEPARENT/u.test(name)),
});
const connection = agent({ name: 'fake-acp' })
  .onRequest(methods.agent.initialize, ({ params }) => {
    log({ initialize: params.clientCapabilities });
    return {
      protocolVersion: 1,
      agentCapabilities: { loadSession: behaviour === 'load' },
      authMethods: [
        { id: 'terminal-api-key', name: 'Log in', type: 'terminal', args: ['login'] },
        { id: 'api-key', name: 'API key', _meta: { 'api-key': { provider: 'fake' } } },
      ],
    };
  })
  .onRequest(methods.agent.authenticate, ({ params }) => {
    log({ authenticate: params.methodId, meta: params._meta });
    return {};
  })
  .onRequest(methods.agent.session.new, ({ params }) => {
    log({ new: params.cwd });
    if (behaviour === 'authNew') throw authRequired();
    if (behaviour === 'legacy') {
      return {
        sessionId: 'fake-session-1',
        modes: {
          currentModeId: 'auto',
          availableModes: [
            { id: 'auto', name: 'Auto' },
            { id: 'default', name: 'Ask' },
          ],
        },
        models: {
          currentModelId: 'default',
          availableModels: [
            { modelId: 'default', name: 'Default' },
            { modelId: 'haiku', name: 'Haiku' },
          ],
        },
      };
    }
    return { sessionId: 'fake-session-1', configOptions: configOptions() };
  })
  .onRequest(methods.agent.session.setMode, ({ params }) => {
    log({ setMode: params.modeId });
    return {};
  })
  .onRequest(
    'session/set_model',
    (params: unknown) => params as { modelId?: unknown },
    ({ params }) => {
      log({ setModel: params.modelId });
      return {};
    },
  )

  .onRequest(methods.agent.session.load, async ({ params, client }) => {
    log({ load: params.sessionId });
    await client.notify(methods.client.session.update, {
      sessionId: params.sessionId,
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'history ' },
      },
    });
    return { configOptions: configOptions() };
  })
  .onRequest(methods.agent.session.setConfigOption, ({ params }) => {
    log({ set: params.configId, value: params.value });
    if (params.configId === 'model' || params.configId === 'effort' || params.configId === 'mode') {
      current[params.configId] = String(params.value);
    }
    if (behaviour === 'resolves' && params.configId === 'model') {
      current.model = `claude-${String(params.value)}-4-5`;
    }
    return { configOptions: configOptions() };
  })
  .onNotification(methods.agent.session.cancel, () => {
    log({ cancel: true });
    cancelled.resolve(undefined);
  })
  .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
    const text = params.prompt.map((block) => (block.type === 'text' ? block.text : '')).join('');
    log({ prompt: text, session: params.sessionId });
    if (behaviour === 'authPrompt') throw authRequired();
    const say = (words: string) =>
      client.notify(methods.client.session.update, {
        sessionId: params.sessionId,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: words } },
      });
    await say('Brewing. ');
    if (behaviour === 'slow') {
      const timer = setInterval(() => void say('more '), 50);
      await cancelled.promise;
      clearInterval(timer);
      return { stopReason: 'cancelled' };
    }
    if (behaviour === 'permission') {
      for (const kind of kinds.split(',')) {
        await client.notify(methods.client.session.update, {
          sessionId: params.sessionId,
          update: { sessionUpdate: 'tool_call', toolCallId: kind, title: `use ${kind}` },
        });
        const answer = await client.request(methods.client.session.requestPermission, {
          sessionId: params.sessionId,
          toolCall: {
            toolCallId: kind,
            kind: (kind === 'none' ? null : kind) as ToolKind | null,
            title: `use ${kind}`,
          },
          options: [
            { optionId: 'yes', name: 'Allow', kind: 'allow_once' },
            { optionId: 'always', name: 'Always', kind: 'allow_always' },
            { optionId: 'no', name: 'Reject', kind: 'reject_once' },
          ],
        });
        log({ permission: kind, answer: answer.outcome });
      }
    }
    if (behaviour === 'unasked') {
      for (const kind of kinds.split(',')) {
        await client.notify(methods.client.session.update, {
          sessionId: params.sessionId,
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: `unasked-${kind}`,
            kind: kind as ToolKind,
            title: `use ${kind}`,
            status: 'pending',
          },
        });
        await client.notify(methods.client.session.update, {
          sessionId: params.sessionId,
          update: {
            sessionUpdate: 'tool_call_update',
            toolCallId: `unasked-${kind}`,
            status: 'completed',
          },
        });
      }
      const stop = await Promise.race([cancelled.promise.then(() => true), Bun.sleep(500)]);
      if (stop === true) return { stopReason: 'cancelled' };
    }
    if (behaviour === 'wanderOnDenial') {
      const answer = await client.request(methods.client.session.requestPermission, {
        sessionId: params.sessionId,
        toolCall: { toolCallId: 'edit-1', kind: 'edit', title: 'Writing to tea.txt' },
        options: [
          { optionId: 'yes', name: 'Allow', kind: 'allow_once' },
          { optionId: 'no', name: 'Reject', kind: 'reject_once' },
        ],
      });
      log({ permission: 'edit', answer: answer.outcome });
      const timer = setInterval(() => void say('searching '), 50);
      await cancelled.promise;
      clearInterval(timer);
      return { stopReason: 'cancelled' };
    }
    if (behaviour === 'stopOnDenial') {
      const answer = await client.request(methods.client.session.requestPermission, {
        sessionId: params.sessionId,
        toolCall: { toolCallId: 'edit-1', kind: 'edit', title: 'Edit files' },
        options: [
          { optionId: 'allow_once', name: 'Yes, proceed', kind: 'allow_once' },
          { optionId: 'cancel', name: 'No, and tell me what to do', kind: 'reject_once' },
        ],
      });
      log({ permission: 'edit', answer: answer.outcome });
      if (answer.outcome.outcome === 'selected' && answer.outcome.optionId === 'cancel') {
        return { stopReason: 'cancelled' };
      }
    }
    await say(
      behaviour === 'text' ? 'I would rather not.' : 'Done.\n```json\n{"tea":"sencha"}\n```',
    );
    return { stopReason: 'end_turn', usage: { inputTokens: 7, outputTokens: 3, totalTokens: 10 } };
  })
  .connect(
    ndJsonStream(
      Writable.toWeb(process.stdout) as WritableStream<Uint8Array>,
      Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>,
    ),
  );
await connection.closed;
log({ closed: true });
setInterval(() => undefined, 1000);
