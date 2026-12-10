import { Annotation, Command, interrupt, type LangGraphRunnableConfig } from '@langchain/langgraph';
import { type PuniServiceCallEnv, parseEnv } from '@puni-monorepo/shared-service';
import { type as arktype } from 'arktype';
import {
  type PuniConversationId,
  type PuniRoundImpediment,
  isProfileHint,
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
import type {
  PuniDescribedSubgraph,
  PuniTaskPerformer,
  PuniTaskWbsStep,
  PuniTreeDifference,
} from './contract';
import {
  PuniRoundTimedOut,
  refuseOutsideEngine,
  PuniWorkflowStateFailed,
  PuniRoundFailed,
  PuniRoundCancelled,
} from './failures';
import { type PuniTaskVisits, visitsMade, visitsMetadata } from './task-visits';
import { checkedRoutes, refuseUndeclaredRoute } from './task-routes';
import { reportingFailures } from './task-failure';
import {
  openHandedOutVisit,
  type PuniHandedOutVisit,
  type PuniVisitWorkspace,
} from './visit-workspace';
import { taskEnvOf } from './task-env';
import { replySchemaOf } from './reply-schema';

type RefusalCode =
  | { readonly code: 'unreadable' | 'schema' }
  | { readonly code: 'judge'; readonly judged?: string | undefined };

/** The refusal's reason is not kept: it may quote the agent or name a path of the host. */
type PuniReplyRefusal = RefusalCode & { readonly made: PuniReplyOrigin };

export interface PuniReplyStamp {
  readonly made: PuniReplyOrigin;
  readonly refusals: readonly PuniReplyRefusal[];
  /** The visit scratch's differences, journalled with the reply; only for a task with a visit workspace. */
  readonly differences?: readonly PuniTreeDifference[] | undefined;
}

export interface PuniTaskTurn {
  readonly refusal?: string | undefined;
  readonly refused?: string | undefined;
  readonly nextInput?: { readonly value: unknown } | undefined;
  readonly conversation?: PuniConversationId | undefined;
  readonly refusals?: number | undefined;
  readonly visitRefusals?: readonly PuniReplyRefusal[] | undefined;
  readonly handOutNow?: boolean | undefined;
}

export const puniChannels = {
  puniInputs: Annotation<Readonly<Record<string, string>>>({
    reducer: (_current, update) => update,
    default: () => ({}),
  }),
  puniTurns: Annotation<Readonly<Record<string, PuniTaskTurn>>>({
    reducer: (current, update) => ({ ...current, ...update }),
    default: () => ({}),
  }),
  puniVisits: Annotation<Readonly<Record<string, number>>>({
    reducer: (current, update) => ({ ...current, ...update }),
    default: () => ({}),
  }),
};

export interface PuniGraphChannelsState {
  readonly puniInputs: Readonly<Record<string, string>>;
  readonly puniTurns: Readonly<Record<string, PuniTaskTurn>>;
  readonly puniVisits?: Readonly<Record<string, number>> | undefined;
}

export type PuniGraphTaskMetadata =
  | {
      readonly kind: 'run';
      readonly step?: PuniTaskWbsStep | undefined;
      readonly visits?: PuniTaskVisits | undefined;
    }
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
      readonly visits?: PuniTaskVisits | undefined;
      readonly thenItself?: true | undefined;
      readonly instructions: string;
      readonly replySchema: Readonly<Record<string, unknown>>;
    };

export type PuniGraphTask<State, Update> = readonly [
  id: string,
  action: (state: State, config: LangGraphRunnableConfig) => Promise<Update | Command>,
  options: {
    readonly metadata: { readonly puni: PuniGraphTaskMetadata };
    ends?: string[];
  },
];

export const envKey = 'puni_env';

/** Refused, naming `envKey`, for a node run outside puni's engine. */
export function envOf(config: LangGraphRunnableConfig): PuniServiceCallEnv {
  const configurable: Readonly<Record<string, unknown>> = config.configurable ?? {};
  const env = parseEnv(configurable[envKey]);
  if (env === undefined) {
    refuseOutsideEngine(
      `the node ran without a puni env in configurable.${envKey}; run it through puni's engine`,
    );
  }
  return env;
}

/** `run` must be safe to repeat: a run resumed before its update was kept runs it again with the same `env.run.executionKey`, which an effect outside the run carries to happen once. */
export function createTask<State extends PuniGraphChannelsState, Update>(
  id: string,
  spec: {
    readonly step?: PuniTaskWbsStep | undefined;
    readonly visits?: PuniTaskVisits | undefined;
    readonly run: (state: State, env: PuniServiceCallEnv, signal: AbortSignal) => Promise<Update>;
  },
): PuniGraphTask<State, Update> {
  const { visits } = spec;
  const bound = visitsMetadata(visits);
  return [
    id,
    reportingFailures(id, async (state: State, config) => {
      const made = visitsMade(state, config, id, visits);
      const signal = config.signal ?? new AbortController().signal;
      const update = checkedRoutes(id, await spec.run(state, taskEnvOf(config, id), signal), []);
      return visits === undefined ? update : { ...update, puniVisits: { [id]: made + 1 } };
    }),
    {
      metadata: {
        puni: { kind: 'run', ...(spec.step === undefined ? {} : { step: spec.step }), ...bound },
      },
    },
  ];
}

export type PuniReplyVerdict<Update> =
  | { readonly kind: 'accepted'; readonly update: Update }
  | { readonly kind: 'refused'; readonly reason: string; readonly code?: string | undefined }
  | { readonly kind: 'again'; readonly nextInput: unknown };

/** A round handed out to its performer; `workspace` is where it works and its judge looks: the visit's scratch, kept until the reply is judged, when its task has a visit workspace, else the run's workspace, and none outside puni's engine. */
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

export interface PuniGraphBlockage {
  readonly blocked: string;
  readonly impediment: PuniRoundImpediment;
}

export type PuniReplySchema = arktype.Any<unknown>;

export type PuniAgentTaskPerforming =
  | { readonly performer: 'person'; readonly pin?: undefined; readonly profileHint?: undefined }
  | { readonly performer?: 'agent'; readonly pin: 'handOut'; readonly profileHint?: undefined }
  | {
      readonly performer?: 'agent';
      readonly pin?: 'perform' | undefined;
      readonly profileHint?: string | undefined;
    };

/** `input` must be pure: LangGraph runs a resumed node again from its start. The task routes itself with `Command`; an edge out of it would be followed on every round. With `visitWorkspace`, each round works in a scratch, as PuniRoundContext says. */
export function createAgentTask<
  State extends PuniGraphChannelsState,
  Update,
  Schema extends PuniReplySchema = PuniReplySchema,
>(
  id: string,
  spec: PuniAgentTaskPerforming & {
    readonly step?: PuniTaskWbsStep | undefined;
    readonly visits?: PuniTaskVisits | undefined;
    readonly instructions: string;
    readonly input: (state: State) => unknown;
    /** Each visit's scratch, opened for its round (see PuniRoundContext); none works in the run's workspace. */
    readonly visitWorkspace?: ((state: State) => PuniVisitWorkspace | undefined) | undefined;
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
  const { visits } = spec;
  const bound = visitsMetadata(visits);
  const thenTargets = typeof spec.then === 'string' ? [spec.then] : spec.then.targets;
  const again = (turn: PuniTaskTurn) =>
    new Command({ goto: id, update: { puniTurns: { [id]: turn } } });
  const blocked = (impediment: PuniRoundImpediment): never => {
    interrupt({ blocked: id, impediment } satisfies PuniGraphBlockage);
    throw new PuniWorkflowStateFailed({
      details: { reason: `the task ${id} was resumed while blocked by ${impediment.kind}` },
    });
  };
  return [
    id,
    reportingFailures(id, async (state: State, config) => {
      const finished = visitsMade(state, config, id, visits);
      const turn = state.puniTurns[id] ?? {};
      const input = turn.nextInput === undefined ? spec.input(state) : turn.nextInput.value;
      const context = roundContextOf(config);
      const visit = spec.visitWorkspace?.(state);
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
      let differences: readonly PuniTreeDifference[] | undefined;
      let handedOut: PuniHandedOutVisit | undefined;
      if (decision.kind === 'blocked') return blocked(decision.by);
      if (decision.kind === 'handOut' || context === undefined || executionKey === undefined) {
        if (visit !== undefined && context !== undefined && executionKey !== undefined) {
          handedOut = await openHandedOutVisit(context, visit, executionKey);
        }
        const workspace = handedOut?.scratch.directory ?? context?.workspace.directory;
        const ticket: PuniGraphTicket = {
          task: id,
          performer,
          ...step,
          instructions: spec.instructions,
          input,
          replySchema: schema,
          ...(turn.refusal === undefined ? {} : { refusal: turn.refusal }),
          ...(workspace === undefined ? {} : { workspace }),
        };
        reply = interrupt(ticket, { responseSchema: { ...schema } });
        differences = await handedOut?.journalDifferences();
      } else {
        limit = decision.profile.limits.refusals;
        const performedRound = await performRound(
          visit === undefined ? context : { ...context, visit },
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
        ({ conversation, differences } = performedRound);
        config.writer?.({
          kind: 'round',
          task: id,
          executionKey,
          tryNumber: performedRound.tryNumber,
        });
        const { outcome } = performedRound;
        made = { kind: 'performed', tries: await triesOf(context, executionKey) };
        if (outcome.kind === 'blocked') return blocked(outcome.by);
        if (outcome.kind === 'failed')
          throw new PuniRoundFailed({ details: { reason: outcome.reason } });
        if (outcome.kind === 'timedOut') {
          throw new PuniRoundTimedOut({ details: { afterMs: outcome.afterMs } });
        }
        if (outcome.kind === 'cancelled') throw config.signal?.reason ?? new PuniRoundCancelled();
        if (outcome.kind === 'unsupported') {
          if (pin === 'perform')
            throw new PuniRoundFailed({
              details: { reason: `the agent cannot do the task: ${outcome.reason}` },
            });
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
      function refuse(refusal: RefusalCode, reason: string): Command {
        const performed = made.kind === 'performed';
        const visitRefusals = [...(turn.visitRefusals ?? []), { ...refusal, made }];
        const refusals = performed ? (turn.refusals ?? 0) + 1 : 0;
        if (performed && refusals >= limit) {
          if (pin === 'perform') {
            throw new PuniRoundFailed({
              details: {
                reason: `the agent's reply was refused ${String(refusals)} times in a row: ${reason}`,
              },
            });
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
        await handedOut?.close();
        return refuse({ code: 'schema' }, `the reply does not meet its schema: ${read.summary}`);
      }
      const verdict = await spec.reply
        .judge(read, state, taskEnvOf(config, id), {
          made,
          refusals: turn.visitRefusals ?? [],
          ...(differences === undefined ? {} : { differences }),
        })
        .finally(() => handedOut?.close());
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
      refuseUndeclaredRoute(id, goto, thenTargets);
      return new Command({
        goto,
        update: {
          ...verdict.update,
          puniTurns: { [id]: {} },
          ...(visits === undefined ? {} : { puniVisits: { [id]: finished + 1 } }),
        },
      });
    }),
    {
      metadata: {
        puni: {
          kind: 'agent',
          performer,
          ...step,
          ...(pin === undefined ? {} : { pin }),
          ...(spec.profileHint === undefined ? {} : { profileHint: spec.profileHint }),
          ...bound,
          ...(thenTargets.includes(id) ? { thenItself: true } : {}),
          instructions: spec.instructions,
          replySchema: schema,
        },
      },
      ends: [id, ...thenTargets],
    },
  ];
}
