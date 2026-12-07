import type { LangGraphRunnableConfig } from '@langchain/langgraph';
import type { PuniServiceCallEnv } from '@puni-monorepo/shared-service';
import { type as arktype } from 'arktype';
import { isExecutionKey, type PuniProfileHint } from './agent-port';
import {
  attemptKeyOf,
  decideRound,
  executionKeyOf,
  performRound,
  roundContextOf,
} from './agent-rounds';
import {
  envOf,
  type PuniGraphTask,
  type PuniGraphChannelsState,
  type PuniReplySchema,
} from './graph-tasks';
import { impedimentReason } from './impediments';

/** Where a round works: a directory, and what every process the round starts runs with beside its own. */
export interface PuniRoundWorkspace {
  readonly directory: string;
  readonly environment: Readonly<Record<string, string>>;
}

/** One round a task asks an agent for, beside its node's own, whose reply meets `Schema`. */
export interface PuniTaskRoundRequest<Schema extends PuniReplySchema = PuniReplySchema> {
  readonly task: string;
  /** Tells this round apart from the node's others, the same on every replay of it. */
  readonly key: string;
  readonly hint?: PuniProfileHint | undefined;
  readonly instructions: string;
  readonly input: unknown;
  readonly replySchema: Schema;
  /** A worktree of its own, where the round may not push or open a pull request; the run's sandbox when none. */
  readonly workspace?: PuniRoundWorkspace | undefined;
}

/** What a round left: its reply, as its schema read it, or why there is none. */
export type PuniTaskRoundResult<Reply = unknown> =
  { readonly reply: Reply } | { readonly failed: string };

/** Rounds a node performs itself, each through the run's profile for its hint. */
export interface PuniTaskRounds {
  perform<Schema extends PuniReplySchema>(
    request: PuniTaskRoundRequest<Schema>,
  ): Promise<PuniTaskRoundResult<Schema['infer']>>;
}

/**
 * The rounds of the node `config` runs. Each is pinned to be performed: a run that chose no
 * profile for its hint fails it naming that. A round in a workspace of its own runs beside the
 * others, with pushing and pull requests forbidden whatever its profile allows; one in the run's
 * sandbox takes its turn there. A replayed round reuses a kept reply.
 */
function roundsOf(config: LangGraphRunnableConfig): PuniTaskRounds {
  return {
    async perform<Schema extends PuniReplySchema>(
      request: PuniTaskRoundRequest<Schema>,
    ): Promise<PuniTaskRoundResult<Schema['infer']>> {
      const context = roundContextOf(config);
      if (context === undefined) {
        return {
          failed: `the task ${request.task} runs outside puni's engine, which performs rounds`,
        };
      }
      const key = `${executionKeyOf(config)}/${request.key}`;
      if (!isExecutionKey(key)) throw new Error(`the round ${request.key} has no key`);
      const executionKey = key;
      const decision = await decideRound(context, {
        task: request.task,
        executionKey,
        pin: 'perform',
        hint: request.hint,
        handOutNow: false,
      });
      if (decision.kind === 'blocked') return { failed: impedimentReason(decision.by) };
      if (decision.kind === 'handOut') {
        return { failed: `the round ${request.key} of ${request.task} was handed out` };
      }
      const { workspace } = request;
      const own =
        workspace === undefined
          ? { context, decision }
          : {
              context: {
                ...context,
                workspace: { kind: 'worktree' as const, ...workspace },
                inSandbox: <Value>(work: () => Promise<Value>) => work(),
              },
              decision: {
                ...decision,
                profile: {
                  ...decision.profile,
                  permissions: {
                    ...decision.profile.permissions,
                    push: 'forbidden' as const,
                    pullRequest: 'forbidden' as const,
                  },
                },
              },
            };
      const { outcome } = await performRound(
        own.context,
        own.decision,
        {
          task: request.task,
          executionKey,
          attemptKey: attemptKeyOf(config),
          conversation: undefined,
          ask: { kind: 'task' },
          instructions: request.instructions,
          input: request.input,
          replySchema: { ...request.replySchema.toJsonSchema({ dialect: null }) },
        },
        config.signal ?? new AbortController().signal,
      );
      if (outcome.kind !== 'replied') {
        return {
          failed:
            outcome.kind === 'blocked'
              ? impedimentReason(outcome.by)
              : outcome.kind === 'failed'
                ? outcome.reason
                : `the round ended ${outcome.kind}`,
        };
      }
      const read = request.replySchema(outcome.reply);
      if (read instanceof arktype.errors) {
        return { failed: `the reply does not meet its schema: ${read.summary}` };
      }
      return { reply: read };
    },
  };
}

/**
 * A task the workflow runs itself, as `runTask`, that also performs agent rounds of its own
 * through `rounds`, such as several at once, each in a worktree of its own.
 */
export function roundsTask<State extends PuniGraphChannelsState, Update>(
  id: string,
  spec: {
    readonly run: (
      state: State,
      env: PuniServiceCallEnv,
      rounds: PuniTaskRounds,
    ) => Promise<Update>;
  },
): PuniGraphTask<State, Update> {
  return [
    id,
    (state, config) => spec.run(state, envOf(config), roundsOf(config)),
    { metadata: { puni: { kind: 'run' } } },
  ];
}
