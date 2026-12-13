import { Annotation } from '@langchain/langgraph';
import type { PuniConversationId } from './agent-port';
import type { PuniReplyOrigin } from './agent-rounds';

export type PuniReplyRefusalCode =
  | { readonly code: 'unreadable' | 'schema' }
  | { readonly code: 'judge'; readonly judged?: string | undefined };

/** The refusal's reason is not kept: it may quote the agent or name a path of the host. */
export type PuniReplyRefusal = PuniReplyRefusalCode & { readonly made: PuniReplyOrigin };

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
