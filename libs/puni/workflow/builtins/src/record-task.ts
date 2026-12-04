import { Annotation } from '@langchain/langgraph';
import { CallRefused, type ServiceCall } from '@puni-monorepo/shared-service';
import { type } from 'arktype';
import {
  agentTask,
  blockTask,
  type GraphTask,
  type PuniState,
  runTask,
} from '@puni-monorepo/shared-workflow';

/** The title, topics and summary a record is filed under. */
export interface RecordValues {
  readonly title: string;
  readonly topics: string;
  readonly summary: string;
}

const latest = <Value>() =>
  Annotation<Value | undefined>({ reducer: (_, next) => next, default: () => undefined });

/** The channels of a workflow that files a record: the values given after a refusal, and why filing was refused. */
export const recordChannels = {
  recordValues: latest<RecordValues>(),
  unfiled: latest<string>(),
};

/** The part of a state {@link recordChannels} gives. */
export interface RecordState extends PuniState {
  readonly recordValues?: RecordValues | undefined;
  readonly unfiled?: string | undefined;
}

/** The values to file under: those given after a refusal, else the run's inputs. */
export function recordValuesOf({ recordValues, puniInputs }: RecordState): RecordValues {
  const { title = '', topics = '', summary = '' } = puniInputs;
  return recordValues ?? { title, topics, summary };
}

/** Files through `file`; a refusal other values can repair is kept as `unfiled`, for {@link recordTask}. Any other failure is thrown. */
export async function fileOrAsk<Filed>(
  file: () => Promise<{ readonly output: Filed }>,
): Promise<{ readonly filed?: Filed; readonly unfiled: string | undefined }> {
  try {
    const { output } = await file();
    return { filed: output, unfiled: undefined };
  } catch (cause) {
    if (cause instanceof CallRefused && cause.details.repair === 'record-values') {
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

/** The node `record`: a person gives other values for a record that was refused, and it goes back to `file`. */
export function recordTask<State extends RecordState>(): GraphTask<
  State,
  { readonly recordValues?: RecordValues } | Partial<PuniState>
> {
  return agentTask<State, { readonly recordValues?: RecordValues }, typeof recordReply>('record', {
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

/** The part of the `puni.*` SDK {@link checkTask} calls. */
export interface RecordsCheckSdk {
  readonly burokrat: {
    readonly check: (call: ServiceCall<{ readonly repo: 'system-records' }>) => Promise<{
      readonly output: { readonly summary: string; readonly findings: readonly unknown[] };
    }>;
  };
}

/** The node `check`: the records repository is checked once a record is filed, and findings block the run until they are fixed. */
export function checkTask<State extends PuniState>(
  puni: RecordsCheckSdk,
): GraphTask<State, { readonly checkSummary?: string }> {
  return runTask<State, { readonly checkSummary?: string }>('check', {
    run: async (_state, env) => {
      const { output } = await puni.burokrat.check({ input: { repo: 'system-records' }, env });
      if (output.findings.length > 0) {
        blockTask(
          `the records check found findings: ${output.summary}, ${String(output.findings.length)} findings`,
        );
      }
      return { checkSummary: output.summary };
    },
  });
}
