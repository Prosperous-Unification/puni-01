import { Annotation, Command, interrupt, type LangGraphRunnableConfig } from '@langchain/langgraph';
import { type PuniServiceCallEnv, parseEnv } from '@puni-monorepo/shared-service';
import { type as arktype } from 'arktype';
import {
  type PuniConversationId,
  type PuniRoundImpediment,
  isProfileHint,
  type PuniJsonSchema,
  type PuniTaskPin,
} from './agent-port';
import {
  decideRound,
  attemptKeyOf,
  executionKeyOf,
  performRound,
  type PuniReplyOrigin,
  roundContextOf,
  triesOf,
} from './agent-rounds';
import type { PuniDescribedSubgraph, PuniTaskPerformer, PuniTaskWbsStep } from './contract';
import { describeInside, type PuniWorkflowGraph } from './graph-description';
import { PuniRoundTimedOut } from './failures';

/** What refused a reply, as {@link PuniReplyRefusal} says. */
type RefusalCode =
  | { readonly code: 'unreadable' | 'schema' }
  | { readonly code: 'judge'; readonly judged?: string | undefined };

/**
 * A refused reply, by how it was made and what refused it: no reply could be read, it missed its
 * schema, or the judge refused it, under its verdict's code as `judged` when it gave one. The reason
 * is not kept, for it may quote the agent or name a path of the host.
 */
export type PuniReplyRefusal = RefusalCode & { readonly made: PuniReplyOrigin };

/**
 * What a judge is told of the reply it is given: how it was made, and every refusal, oldest first,
 * since the task was last accepted or first reached.
 */
export interface PuniReplyStamp {
  readonly made: PuniReplyOrigin;
  readonly refusals: readonly PuniReplyRefusal[];
}

/**
 * What an agent task carries between its rounds: the reason its last reply was refused, and that
 * reply as text when a performed round gave it, or the input it is given again with; the conversation its performed rounds continue; how many
 * performed rounds in a row were refused; every refusal since the task was last accepted; and whether it is handed out from now on, its
 * refusals run out or its schema one its agent cannot be held to.
 */
export interface PuniTaskTurn {
  readonly refusal?: string | undefined;
  readonly refused?: string | undefined;
  readonly nextInput?: { readonly value: unknown } | undefined;
  readonly conversation?: PuniConversationId | undefined;
  readonly refusals?: number | undefined;
  readonly visitRefusals?: readonly PuniReplyRefusal[] | undefined;
  readonly handOutNow?: boolean | undefined;
}

/**
 * The channels every puni workflow's state holds beside its own, spread into its
 * `Annotation.Root`: the run's inputs by name, which the engine sets when the run starts, and each
 * handed-out task's {@link PuniTaskTurn} by task id.
 */
export const puniChannels = {
  puniInputs: Annotation<Readonly<Record<string, string>>>({
    reducer: (_current, update) => update,
    default: () => ({}),
  }),
  puniTurns: Annotation<Readonly<Record<string, PuniTaskTurn>>>({
    reducer: (current, update) => ({ ...current, ...update }),
    default: () => ({}),
  }),
};

/** The state a puni task reads: its workflow's own, and {@link puniChannels}. */
export interface PuniGraphChannelsState {
  readonly puniInputs: Readonly<Record<string, string>>;
  readonly puniTurns: Readonly<Record<string, PuniTaskTurn>>;
}

/**
 * What a task tells puni about itself, kept as the node's metadata under `puni` so `describe`
 * reads it from the compiled graph: whether the workflow runs it, runs a subgraph, or hands it out, to whom, the
 * WBS step it does, a handed-out task's instructions, reply schema, pin and profile hint, and what
 * is inside a subgraph, or why puni cannot read it.
 */
export type PuniGraphTaskMetadata =
  | { readonly kind: 'run'; readonly step?: PuniTaskWbsStep | undefined }
  | {
      readonly kind: 'subgraph';
      readonly step?: PuniTaskWbsStep | undefined;
      readonly inside: PuniDescribedSubgraph | { readonly problem: string };
    }
  | {
      readonly kind: 'agent';
      readonly performer: PuniTaskPerformer;
      readonly step?: PuniTaskWbsStep | undefined;
      readonly pin?: PuniTaskPin | undefined;
      readonly profileHint?: string | undefined;
      readonly instructions: string;
      readonly replySchema: Readonly<Record<string, unknown>>;
    };

/**
 * A node of a puni workflow, as LangGraph's `addNode` takes it: its id, the action, and the
 * options holding its {@link PuniGraphTaskMetadata} and, for a task that loops back to itself, the
 * nodes it may go to. Spread it into `addNode`: `.addNode(...task)`.
 */
export type PuniGraphTask<State, Update> = readonly [
  id: string,
  action: (state: State, config: LangGraphRunnableConfig) => Promise<Update | Command>,
  options: {
    readonly metadata: { readonly puni: PuniGraphTaskMetadata };
    ends?: string[];
  },
];

/** The key of a run's {@link PuniServiceCallEnv} in LangGraph's `configurable`, set by the engine on each step. */
export const envKey = 'puni_env';

/**
 * The env of the step running a node, from `config.configurable[envKey]`. A node run outside
 * puni's engine has none, which is refused naming the key.
 */
export function envOf(config: LangGraphRunnableConfig): PuniServiceCallEnv {
  const configurable: Readonly<Record<string, unknown>> = config.configurable ?? {};
  const env = parseEnv(configurable[envKey]);
  if (env === undefined) {
    throw new Error(
      `the node ran without a puni env in configurable.${envKey}; run it through puni's engine`,
    );
  }
  return env;
}

/**
 * The env of the step running the node of task `id`, its run naming the task and the node's
 * execution key, which LangGraph keeps the same each time it runs the node again from the same
 * checkpoint. A node run with no run in its env is given none.
 */
function taskEnvOf(config: LangGraphRunnableConfig, id: string): PuniServiceCallEnv {
  const env = envOf(config);
  if (env.run === undefined) return env;
  const info: unknown = 'executionInfo' in config ? config.executionInfo : undefined;
  const key: unknown =
    typeof info === 'object' && info !== null ? Reflect.get(info, 'taskId') : undefined;
  return {
    ...env,
    run: { ...env.run, task: id, ...(typeof key === 'string' ? { executionKey: key } : {}) },
  };
}

/**
 * A task the workflow runs itself: `run` reads the state and the step's env, and answers a state
 * update, as any LangGraph node does. It must be safe to repeat: a run resumed before its update
 * was kept runs it again, with the same `env.run.executionKey`, which a call with an effect
 * outside the run carries to do it once. One that waits on someone outside the run throws through
 * `blockTask`. `run` is also given the step's signal, aborted when the step loses its run's lease
 * or is cancelled, so work outside this process, such as a container, can be stopped.
 */
export function runTask<State extends PuniGraphChannelsState, Update>(
  id: string,
  spec: {
    readonly step?: PuniTaskWbsStep | undefined;
    readonly run: (state: State, env: PuniServiceCallEnv, signal: AbortSignal) => Promise<Update>;
  },
): PuniGraphTask<State, Update> {
  return [
    id,
    (state, config) =>
      spec.run(state, taskEnvOf(config, id), config.signal ?? new AbortController().signal),
    {
      metadata: { puni: { kind: 'run', ...(spec.step === undefined ? {} : { step: spec.step }) } },
    },
  ];
}

/**
 * What a judge makes of a reply that met its schema: `accepted`, with the state `update` the task
 * ends with; `refused`, the task handed out again with the reason, and the {@link PuniReplyRefusal} kept
 * with the `code`, a fixed word of the judge's own; or `again`, the reply taken as
 * one round and the task handed out again with `nextInput`.
 */
export type PuniReplyVerdict<Update> =
  | { readonly kind: 'accepted'; readonly update: Update }
  | { readonly kind: 'refused'; readonly reason: string; readonly code?: string | undefined }
  | { readonly kind: 'again'; readonly nextInput: unknown };

/**
 * The ticket a handed-out task pauses its run with, as LangGraph's interrupt carries it: the task,
 * who performs it, its step, its instructions, the input it works on, the reply schema, the reason
 * the last reply was refused, if one was, and the directory the run works in, when it works in
 * one of its own.
 */
export interface PuniGraphTicket {
  readonly task: string;
  readonly performer: PuniTaskPerformer;
  readonly step?: PuniTaskWbsStep | undefined;
  readonly instructions: string;
  readonly input: unknown;
  readonly replySchema: Readonly<Record<string, unknown>>;
  readonly refusal?: string | undefined;
  readonly workspace?: string | undefined;
}

/**
 * What a task blocked by an impediment pauses its run with, as LangGraph's interrupt carries it,
 * so the tasks running beside it go on: the task and what stops it. The next step runs it again.
 */
export interface PuniGraphBlockage {
  readonly blocked: string;
  readonly impediment: PuniRoundImpediment;
}

/** The reply schema a task declares: an ArkType type, whose output the task's judge is given. */
export type PuniReplySchema = arktype.Any<unknown>;

/**
 * How an agent task is performed: by a person, always handed out; by an agent, pinned to be
 * handed out; or by an agent the run's profile for `profileHint` performs, pinned to be performed
 * when `pin` says so, else handed out in a run that chose no profile.
 */
export type PuniAgentTaskPerforming =
  | { readonly performer: 'person'; readonly pin?: undefined; readonly profileHint?: undefined }
  | { readonly performer?: 'agent'; readonly pin: 'handOut'; readonly profileHint?: undefined }
  | {
      readonly performer?: 'agent';
      readonly pin?: 'perform' | undefined;
      readonly profileHint?: string | undefined;
    };

/**
 * The JSON schema of a reply as an agent gives it, without `$schema`, which not every agent's
 * reader of schemas knows. A `schema` no JSON schema can hold, such as one with a predicate or a
 * morph, is refused naming the task: its agent could not be told the rule.
 */
function replySchemaOf(id: string, schema: PuniReplySchema): PuniJsonSchema {
  try {
    return { ...schema.toJsonSchema({ dialect: null }) };
  } catch (cause) {
    throw new Error(`the reply schema of the task ${id} has no JSON schema`, { cause });
  }
}

/**
 * A task an agent, or a person when `performer` says so, does from its instructions and input,
 * answering a reply that must meet `reply.schema`, then `reply.judge`. Where the run chose a
 * profile, puni performs it through that profile's agent; otherwise, or when the task is pinned
 * `handOut`, the node pauses the run with its {@link PuniGraphTicket} through LangGraph's `interrupt`
 * and the reply comes with the resume. A refused reply, or one the judge takes as a round, gives
 * the task again; after `limits.refusals` performed refusals in a row it is handed out, or fails
 * when pinned `perform`. An accepted one ends the task with the judge's update and goes to
 * `then`: a node's id, LangGraph's `END`, or a route of the update and state with every target it
 * may answer. A task routes itself with LangGraph's `Command`, so the workflow adds no edge out of
 * it: LangGraph would follow such an edge on every round too. A round that cannot be performed
 * pauses the task with a {@link PuniGraphBlockage} naming what stops it, and the tasks beside it go on.
 *
 * LangGraph runs a resumed node again from its start, so `input` must be pure: it runs once per
 * round and again on each resume. The judge runs after the reply arrives, once per resume, and
 * may call the SDK. It is told how the reply was made, as a {@link PuniReplyStamp}. Its env names the
 * task and its execution key, the same when a lost step makes it judge the same reply again, so a
 * call with an effect outside the run carries the key to do it once.
 */
export function agentTask<
  State extends PuniGraphChannelsState,
  Update,
  Schema extends PuniReplySchema = PuniReplySchema,
>(
  id: string,
  spec: PuniAgentTaskPerforming & {
    readonly step?: PuniTaskWbsStep | undefined;
    readonly instructions: string;
    readonly input: (state: State) => unknown;
    readonly reply: {
      readonly schema: Schema;
      readonly judge: (
        reply: Schema['infer'],
        state: State,
        env: PuniServiceCallEnv,
        stamp: PuniReplyStamp,
      ) => Promise<PuniReplyVerdict<Update>>;
    };
    readonly then:
      | string
      | {
          readonly route: (update: Update, state: State) => string;
          readonly targets: readonly string[];
        };
  },
): PuniGraphTask<State, Update | Partial<PuniGraphChannelsState>> {
  const performer = spec.performer ?? 'agent';
  const pin: PuniTaskPin | undefined = performer === 'person' ? 'handOut' : spec.pin;
  const step = spec.step === undefined ? {} : { step: spec.step };
  const schema = replySchemaOf(id, spec.reply.schema);
  const again = (turn: PuniTaskTurn) =>
    new Command({ goto: id, update: { puniTurns: { [id]: turn } } });
  const blocked = (impediment: PuniRoundImpediment): never => {
    interrupt({ blocked: id, impediment } satisfies PuniGraphBlockage);
    throw new Error(`the task ${id} was resumed while blocked by ${impediment.kind}`);
  };
  return [
    id,
    async (state, config) => {
      const turn = state.puniTurns[id] ?? {};
      const input = turn.nextInput === undefined ? spec.input(state) : turn.nextInput.value;
      const context = roundContextOf(config);
      const executionKey = context === undefined ? undefined : executionKeyOf(config);
      const decision =
        context === undefined || executionKey === undefined
          ? ({ kind: 'handOut' } as const)
          : await decideRound(context, {
              task: id,
              executionKey,
              pin,
              hint: isProfileHint(spec.profileHint) ? spec.profileHint : undefined,
              handOutNow: turn.handOutNow === true,
            });
      let reply: unknown;
      let answer: string | undefined;
      let made: PuniReplyOrigin = { kind: 'handedOut' };
      let limit = Number.POSITIVE_INFINITY;
      let conversation = turn.conversation;
      if (decision.kind === 'blocked') return blocked(decision.by);
      if (decision.kind === 'handOut' || context === undefined || executionKey === undefined) {
        const ticket: PuniGraphTicket = {
          task: id,
          performer,
          ...step,
          instructions: spec.instructions,
          input,
          replySchema: schema,
          ...(turn.refusal === undefined ? {} : { refusal: turn.refusal }),
          ...(context === undefined ? {} : { workspace: context.workspace.directory }),
        };
        reply = interrupt(ticket, { responseSchema: { ...schema } });
      } else {
        limit = decision.profile.limits.refusals;
        const performedRound = await performRound(
          context,
          decision,
          {
            task: id,
            executionKey,
            attemptKey: attemptKeyOf(config),
            conversation,
            ask:
              turn.refusal === undefined
                ? { kind: 'task' }
                : {
                    kind: 'refusal',
                    reason: turn.refusal,
                    ...(turn.refused === undefined ? {} : { reply: turn.refused }),
                  },
            instructions: spec.instructions,
            input,
            replySchema: schema,
          },
          config.signal ?? new AbortController().signal,
        );
        conversation = performedRound.conversation;
        config.writer?.({
          kind: 'round',
          task: id,
          executionKey,
          tryNumber: performedRound.tryNumber,
        });
        const { outcome } = performedRound;
        made = { kind: 'performed', tries: await triesOf(context, executionKey) };
        if (outcome.kind === 'blocked') return blocked(outcome.by);
        if (outcome.kind === 'failed') throw new Error(outcome.reason);
        if (outcome.kind === 'timedOut') {
          throw new PuniRoundTimedOut({ details: { afterMs: outcome.afterMs } });
        }
        if (outcome.kind === 'cancelled') throw config.signal?.reason ?? new Error('cancelled');
        if (outcome.kind === 'unsupported') {
          if (pin === 'perform') throw new Error(`the agent cannot do the task: ${outcome.reason}`);
          return again({ ...turn, conversation, handOutNow: true });
        }
        reply = outcome.kind === 'replied' ? outcome.reply : undefined;
        answer = outcome.kind === 'unreadable' ? outcome.text : JSON.stringify(reply);
        if (outcome.kind === 'unreadable') {
          return refuse(
            { code: 'unreadable' },
            `no reply could be read from the agent's answer: ${outcome.text.slice(0, 200)}`,
          );
        }
      }
      /** The task handed out again with `reason`, on the same input, a follow-up's kept. */
      function refuse(refusal: RefusalCode, reason: string): Command {
        const performed = made.kind === 'performed';
        const visitRefusals = [...(turn.visitRefusals ?? []), { ...refusal, made }];
        const refusals = performed ? (turn.refusals ?? 0) + 1 : 0;
        if (performed && refusals >= limit) {
          if (pin === 'perform') {
            throw new Error(
              `the agent's reply was refused ${String(refusals)} times in a row: ${reason}`,
            );
          }
          return again({
            refusal: reason,
            nextInput: turn.nextInput,
            conversation,
            visitRefusals,
            handOutNow: true,
          });
        }
        return again({
          refusal: reason,
          nextInput: turn.nextInput,
          ...(answer === undefined ? {} : { refused: answer }),
          conversation,
          refusals,
          visitRefusals,
          ...(turn.handOutNow === true ? { handOutNow: true } : {}),
        });
      }
      const read: unknown = spec.reply.schema(reply);
      if (read instanceof arktype.errors) {
        return refuse({ code: 'schema' }, `the reply does not meet its schema: ${read.summary}`);
      }
      const verdict = await spec.reply.judge(read, state, taskEnvOf(config, id), {
        made,
        refusals: turn.visitRefusals ?? [],
      });
      if (verdict.kind === 'refused') {
        const judged = verdict.code === undefined ? {} : { judged: verdict.code };
        return refuse({ code: 'judge', ...judged }, verdict.reason);
      }
      if (verdict.kind === 'again') {
        return again({
          nextInput: { value: verdict.nextInput },
          conversation,
          ...(turn.visitRefusals === undefined ? {} : { visitRefusals: turn.visitRefusals }),
          ...(turn.handOutNow === true ? { handOutNow: true } : {}),
        });
      }
      const goto =
        typeof spec.then === 'string' ? spec.then : spec.then.route(verdict.update, state);
      return new Command({ goto, update: { ...verdict.update, puniTurns: { [id]: {} } } });
    },
    {
      metadata: {
        puni: {
          kind: 'agent',
          performer,
          ...step,
          ...(pin === undefined ? {} : { pin }),
          ...(spec.profileHint === undefined ? {} : { profileHint: spec.profileHint }),
          instructions: spec.instructions,
          replySchema: schema,
        },
      },
      ends: [id, ...(typeof spec.then === 'string' ? [spec.then] : spec.then.targets)],
    },
  ];
}

/**
 * A task that runs a subgraph of puni tasks with a state schema of its own, given uncompiled so
 * what is inside it is part of the workflow's description and digest: `input` maps the parent's
 * state to the subgraph's input, and `output` maps the subgraph's final state to the parent's
 * update. Run inside a node rather than added as one, a subgraph never hands the parent's
 * appending channels back to be appended twice; a pause inside it pauses the parent's run, which
 * resumes into it. The node runs again from its start on resume, so `input` must be pure.
 */
export function subgraphTask<State extends PuniGraphChannelsState, Update, ChildInput, ChildState>(
  id: string,
  spec: {
    readonly step?: PuniTaskWbsStep | undefined;
    readonly graph: Omit<PuniWorkflowGraph, 'compile'> & {
      compile(): {
        invoke(input: ChildInput, config: LangGraphRunnableConfig): Promise<ChildState>;
      };
    };
    readonly input: (state: State) => ChildInput;
    readonly output: (child: ChildState, state: State) => Update;
  },
): PuniGraphTask<State, Update> {
  const compiled = spec.graph.compile();
  return [
    id,
    async (state, config) => spec.output(await compiled.invoke(spec.input(state), config), state),
    {
      metadata: {
        puni: {
          kind: 'subgraph',
          ...(spec.step === undefined ? {} : { step: spec.step }),
          inside: describeInside(spec.graph),
        },
      },
    },
  ];
}
