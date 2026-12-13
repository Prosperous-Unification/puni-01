import { PuniServiceCallRefused } from '@puni-monorepo/shared-service';
import { type } from 'arktype';
import {
  createAgentTask,
  type PuniGraphTask,
  type PuniGraphChannelsState,
} from '@puni-monorepo/shared-workflow';
import { lastValueChannel } from './closing';

export interface PuniRecordTaskValues {
  readonly title: string;
  readonly topics: string;
  readonly summary: string;
}

export const recordChannels = {
  recordValues: lastValueChannel<PuniRecordTaskValues>(),
  unfiled: lastValueChannel<string>(),
};

export interface PuniRecordTaskState extends PuniGraphChannelsState {
  readonly recordValues?: PuniRecordTaskValues | undefined;
  readonly unfiled?: string | undefined;
}

export function recordValuesOf({
  recordValues,
  puniInputs,
}: PuniRecordTaskState): PuniRecordTaskValues {
  const { title = '', topics = '', summary = '' } = puniInputs;
  return recordValues ?? { title, topics, summary };
}

export async function fileOrAsk<Filed>(
  file: () => Promise<{ readonly output: Filed }>,
): Promise<{ readonly filed?: Filed; readonly unfiled: string | undefined }> {
  try {
    const { output } = await file();
    return { filed: output, unfiled: undefined };
  } catch (cause) {
    if (cause instanceof PuniServiceCallRefused && cause.details.repair === 'record-values') {
      return { unfiled: cause.message };
    }
    throw cause;
  }
}

const recordReply = type({
  '+': 'reject',
  title: 'string > 0',
  topics: 'string > 0',
  summary: 'string > 0',
});

export function createRecordTask<State extends PuniRecordTaskState>(): PuniGraphTask<
  State,
  { readonly recordValues?: PuniRecordTaskValues } | Partial<PuniGraphChannelsState>
> {
  return createAgentTask<
    State,
    { readonly recordValues?: PuniRecordTaskValues },
    typeof recordReply
  >('record', {
    performer: 'person',
    instructions:
      'The record could not be filed for the reason given. Give it a title, topics and a summary that can be.',
    input: (state) => ({ reason: state.unfiled, ...recordValuesOf(state) }),
    reply: {
      schema: recordReply,
      judge: (recordValues) =>
        Promise.resolve({ kind: 'accepted', update: { recordValues } } as const),
    },
    then: 'file',
  });
}
