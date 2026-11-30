import { Annotation, Command, interrupt, type LangGraphRunnableConfig } from '@langchain/langgraph';
import { type Env, parseEnv } from '@puni-monorepo/shared-service';
import { Ajv, type ValidateFunction } from 'ajv';
import type { TaskPerformer, TaskStep } from './contract';

/**
 * What a handed-out task carries between its rounds: the reason its last reply was refused, or
 * the input it is handed out again with.
 */
export interface TaskTurn {
  readonly refusal?: string | undefined;
  readonly nextInput?: { readonly value: unknown } | undefined;
}

/**
 * The channels every puni workflow's state holds beside its own, spread into its
 * `Annotation.Root`: the run's inputs by name, which the engine sets when the run starts, and each
 * handed-out task's {@link TaskTurn} by task id.
 */
export const puniChannels = {
  puniInputs: Annotation<Readonly<Record<string, string>>>({
    reducer: (_current, update) => update,
    default: () => ({}),
  }),
  puniTurns: Annotation<Readonly<Record<string, TaskTurn>>>({
    reducer: (current, update) => ({ ...current, ...update }),
    default: () => ({}),
  }),
};

/** The state a puni task reads: its workflow's own, and {@link puniChannels}. */
export interface PuniState {
  readonly puniInputs: Readonly<Record<string, string>>;
  readonly puniTurns: Readonly<Record<string, TaskTurn>>;
}

/**
 * What a task tells puni about itself, kept as the node's metadata under `puni` so `describe`
 * reads it from the compiled graph: whether the workflow runs it, runs a subgraph, or hands it out, to whom, the
 * WBS step it does, and a handed-out task's instructions and reply schema.
 */
export type GraphTaskMetadata =
  | { readonly kind: 'run'; readonly step?: TaskStep | undefined }
  | { readonly kind: 'subgraph'; readonly step?: TaskStep | undefined }
  | {
      readonly kind: 'agent';
      readonly performer: TaskPerformer;
      readonly step?: TaskStep | undefined;
      readonly instructions: string;
      readonly replySchema: Readonly<Record<string, unknown>>;
    };

/**
 * A node of a puni workflow, as LangGraph's `addNode` takes it: its id, the action, and the
 * options holding its {@link GraphTaskMetadata} and, for a task that loops back to itself, the
 * nodes it may go to. Spread it into `addNode`: `.addNode(...task)`.
 */
export type GraphTask<State, Update> = readonly [
  id: string,
  action: (state: State, config: LangGraphRunnableConfig) => Promise<Update | Command>,
  options: {
    readonly metadata: { readonly puni: GraphTaskMetadata };
    ends?: string[];
  },
];

/** The key of a run's {@link Env} in LangGraph's `configurable`, set by the engine on each step. */
export const envKey = 'puni_env';

/**
 * The env of the step running a node, from `config.configurable[envKey]`. A node run outside
 * puni's engine has none, which is refused naming the key.
 */
export function envOf(config: LangGraphRunnableConfig): Env {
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
 * A task the workflow runs itself: `run` reads the state and the step's env, and answers a state
 * update, as any LangGraph node does. It must be safe to repeat: a run resumed before its update
 * was kept runs it again. One that waits on someone outside the run throws through `blockTask`.
 */
export function runTask<State extends PuniState, Update>(
  id: string,
  spec: {
    readonly step?: TaskStep | undefined;
    readonly run: (state: State, env: Env) => Promise<Update>;
  },
): GraphTask<State, Update> {
  return [
    id,
    (state, config) => spec.run(state, envOf(config)),
    {
      metadata: { puni: { kind: 'run', ...(spec.step === undefined ? {} : { step: spec.step }) } },
    },
  ];
}

/**
 * What a judge makes of a reply that met its schema: `accepted`, with the state `update` the task
 * ends with; `refused`, the task handed out again with the reason; or `again`, the reply taken as
 * one round and the task handed out again with `nextInput`.
 */
export type ReplyVerdict<Update> =
  | { readonly kind: 'accepted'; readonly update: Update }
  | { readonly kind: 'refused'; readonly reason: string }
  | { readonly kind: 'again'; readonly nextInput: unknown };

/**
 * The ticket a handed-out task pauses its run with, as LangGraph's interrupt carries it: the task,
 * who performs it, its step, its instructions, the input it works on, the reply schema, and the
 * reason the last reply was refused, if one was.
 */
export interface GraphTicket {
  readonly task: string;
  readonly performer: TaskPerformer;
  readonly step?: TaskStep | undefined;
  readonly instructions: string;
  readonly input: unknown;
  readonly replySchema: Readonly<Record<string, unknown>>;
  readonly refusal?: string | undefined;
}

const ajv = new Ajv({ allErrors: true });
const validators = new WeakMap<object, ValidateFunction>();

/** Why `reply` does not meet `schema`, or `undefined` when it does. */
function schemaProblem(
  schema: Readonly<Record<string, unknown>>,
  reply: unknown,
): string | undefined {
  let validate = validators.get(schema);
  if (validate === undefined) {
    validate = ajv.compile(schema);
    validators.set(schema, validate);
  }
  return validate(reply)
    ? undefined
    : `the reply does not meet its schema: ${ajv.errorsText(validate.errors)}`;
}

/**
 * A task handed out of the run to an agent, or to a person when `performer` says so: the node
 * pauses the run with its {@link GraphTicket} through LangGraph's `interrupt`, and the reply the
 * run is resumed with must meet `reply.schema`, then `reply.judge`. A refused reply, or one the
 * judge takes as a round, hands the task out again; an accepted one ends the task with the judge's
 * update and goes to `then`: a node's id, LangGraph's `END`, or a route of the update and state
 * with every target it may answer. A handed-out task routes itself with LangGraph's `Command`, so
 * the workflow adds no edge out of it: LangGraph would follow such an edge on every round too.
 *
 * LangGraph runs a resumed node again from its start, so `input` must be pure: it runs once per
 * hand-out and again on each resume. The judge runs after the reply arrives, once per resume, and
 * may call the SDK.
 */
export function agentTask<State extends PuniState, Update>(
  id: string,
  spec: {
    readonly performer?: TaskPerformer | undefined;
    readonly step?: TaskStep | undefined;
    readonly instructions: string;
    readonly input: (state: State) => unknown;
    readonly reply: {
      readonly schema: Readonly<Record<string, unknown>>;
      readonly judge: (reply: unknown, state: State, env: Env) => Promise<ReplyVerdict<Update>>;
    };
    readonly then:
      | string
      | {
          readonly route: (update: Update, state: State) => string;
          readonly targets: readonly string[];
        };
  },
): GraphTask<State, Update | Partial<PuniState>> {
  const performer = spec.performer ?? 'agent';
  const step = spec.step === undefined ? {} : { step: spec.step };
  const again = (turn: TaskTurn) =>
    new Command({ goto: id, update: { puniTurns: { [id]: turn } } });
  return [
    id,
    async (state, config) => {
      const turn = state.puniTurns[id] ?? {};
      const ticket: GraphTicket = {
        task: id,
        performer,
        ...step,
        instructions: spec.instructions,
        input: turn.nextInput === undefined ? spec.input(state) : turn.nextInput.value,
        replySchema: spec.reply.schema,
        ...(turn.refusal === undefined ? {} : { refusal: turn.refusal }),
      };
      const reply: unknown = interrupt(ticket, { responseSchema: { ...spec.reply.schema } });
      const problem = schemaProblem(spec.reply.schema, reply);
      if (problem !== undefined) return again({ ...turn, refusal: problem });
      const verdict = await spec.reply.judge(reply, state, envOf(config));
      if (verdict.kind === 'refused') return again({ ...turn, refusal: verdict.reason });
      if (verdict.kind === 'again') return again({ nextInput: { value: verdict.nextInput } });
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
          instructions: spec.instructions,
          replySchema: spec.reply.schema,
        },
      },
      ends: [id, ...(typeof spec.then === 'string' ? [spec.then] : spec.then.targets)],
    },
  ];
}

/**
 * A task that runs a compiled subgraph with a state schema of its own: `input` maps the parent's
 * state to the subgraph's input, and `output` maps the subgraph's final state to the parent's
 * update. Run inside a node rather than added as one, a subgraph never hands the parent's
 * appending channels back to be appended twice; a pause inside it pauses the parent's run, which
 * resumes into it. The node runs again from its start on resume, so `input` must be pure.
 */
export function subgraphTask<State extends PuniState, Update, ChildInput, ChildState>(
  id: string,
  spec: {
    readonly step?: TaskStep | undefined;
    readonly graph: {
      invoke(input: ChildInput, config: LangGraphRunnableConfig): Promise<ChildState>;
    };
    readonly input: (state: State) => ChildInput;
    readonly output: (child: ChildState, state: State) => Update;
  },
): GraphTask<State, Update> {
  return [
    id,
    async (state, config) => spec.output(await spec.graph.invoke(spec.input(state), config), state),
    {
      metadata: {
        puni: { kind: 'subgraph', ...(spec.step === undefined ? {} : { step: spec.step }) },
      },
    },
  ];
}
