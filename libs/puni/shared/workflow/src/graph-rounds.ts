import type { PuniOrFailure } from '@puni-monorepo/shared-failures';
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
import type { PuniProcessWorkspace } from './contract';
import { impedimentReason } from './impediments';
import { checkedRoutes } from './task-routes';
import { reportingFailures } from './task-failure';
import { PuniWorkflowDefective } from './failures';

export interface PuniTaskRoundRequest<Schema extends PuniReplySchema = PuniReplySchema> {
  readonly task: string;
  /** The same on every replay of the round. */
  readonly key: string;
  readonly hint?: PuniProfileHint | undefined;
  readonly instructions: string;
  readonly input: unknown;
  readonly replySchema: Schema;
  /** Where the round may not push or open a pull request; the run's sandbox when none. */
  readonly workspace?: PuniProcessWorkspace | undefined;
}

export type PuniTaskRoundResult<Reply = unknown> = PuniOrFailure<{ readonly reply: Reply }>;

export interface PuniTaskRounds {
  perform<Schema extends PuniReplySchema>(
    request: PuniTaskRoundRequest<Schema>,
  ): Promise<PuniTaskRoundResult<Schema['infer']>>;
}

/** Each round is pinned to be performed: a run with no profile for its hint fails it. A replayed round reuses its kept reply. */
function roundsOf(config: LangGraphRunnableConfig): PuniTaskRounds {
  return {
    async perform<Schema extends PuniReplySchema>(
      request: PuniTaskRoundRequest<Schema>,
    ): Promise<PuniTaskRoundResult<Schema['infer']>> {
      const context = roundContextOf(config);
      if (context === undefined) {
        return {
          failure: `the task ${request.task} runs outside puni's engine, which performs rounds`,
        };
      }
      const key = `${executionKeyOf(config)}/${request.key}`;
      if (!isExecutionKey(key))
        throw new PuniWorkflowDefective({
          details: { reason: `the round ${request.key} has no key` },
        });
      const executionKey = key;
      const decision = await decideRound(context, {
        task: request.task,
        executionKey,
        pin: 'perform',
        hint: request.hint,
        handOutNow: false,
      });
      if (decision.kind === 'blocked') return { failure: impedimentReason(decision.by) };
      if (decision.kind === 'handOut') {
        return { failure: `the round ${request.key} of ${request.task} was handed out` };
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
          failure:
            outcome.kind === 'blocked'
              ? impedimentReason(outcome.by)
              : outcome.kind === 'failed'
                ? outcome.reason
                : `the round ended ${outcome.kind}`,
        };
      }
      const read = request.replySchema(outcome.reply);
      if (read instanceof arktype.errors) {
        return { failure: `the reply does not meet its schema: ${read.summary}` };
      }
      return { reply: read };
    },
  };
}

export function createRoundsTask<State extends PuniGraphChannelsState, Update>(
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
    reportingFailures(id, async (state: State, config) =>
      checkedRoutes(id, await spec.run(state, envOf(config), roundsOf(config)), []),
    ),
    { metadata: { puni: { kind: 'run' } } },
  ];
}
