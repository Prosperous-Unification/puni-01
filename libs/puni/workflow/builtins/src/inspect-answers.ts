import type { InspectionReply } from '@puni-monorepo/shared-inspection';
import type { Env, ServiceCall } from '@puni-monorepo/shared-service';
import { kept } from './closing';

type InterviewReply = InspectionReply['interview'];

/** One SDK call as a workflow sees it: its bag in, its output out. */
type Call<Input, Output> = (call: ServiceCall<Input>) => Promise<{ readonly output: Output }>;

/** The part of the `puni.*` SDK that keeps a run's answers file. */
export interface AnswersSdk {
  readonly answer: Call<
    {
      readonly state: string;
      readonly entry: { readonly id: string; readonly ticket: number } & (
        | { readonly kind: 'taken' }
        | {
            readonly kind: 'finish';
            readonly verdict: 'proceed' | 'reject' | 'abandon';
            readonly reason: string;
          }
      );
    },
    { readonly reply: InterviewReply }
  >;
  readonly answers: Call<
    { readonly state: string },
    { readonly reply: InterviewReply; readonly finished: number }
  >;
}

/**
 * `given` with everything the answers file holds. Of a question the file says something of, only that
 * counts; and of two finishes of a ticket, the file's, which is the later.
 */
function mergeAnswers(given: InterviewReply, filed: InterviewReply): InterviewReply {
  const ids = new Set(filed.answers.map(({ id }) => id));
  const said = new Set([...filed.answers, ...filed.defer].map(({ question }) => question));
  const finish = filed.finish?.ticket === given.finish?.ticket ? filed.finish : given.finish;
  return {
    answers: [...given.answers.filter(({ id }) => !ids.has(id)), ...filed.answers],
    defer: [...given.defer.filter(({ question }) => !said.has(question)), ...filed.defer],
    ...(finish === undefined ? {} : { finish }),
  };
}

/**
 * Closes the answers file after a finish of `ticket` that `given` holds, and answers `given` with
 * everything the file then holds. The finish is in the file before it is closed, so the file alone
 * says what was taken.
 */
export async function closeAnswers(
  sdk: AnswersSdk,
  given: InterviewReply,
  ticket: number,
  env: Env,
): Promise<InterviewReply> {
  const { answer, answers } = sdk;
  const state = kept(env.run?.state, 'state file in its env');
  const { output: before } = await answers({ input: { state }, env });
  const { finish } = given;
  if (finish !== undefined && before.reply.finish?.ticket !== ticket && before.finished < ticket) {
    const entry = { ...finish, id: `finish-${String(ticket)}`, kind: 'finish' } as const;
    await answer({ input: { state, entry }, env });
  }
  const entry = { id: `taken-${String(ticket)}`, ticket, kind: 'taken' } as const;
  const { output: closed } = await answer({ input: { state, entry }, env });
  return mergeAnswers(given, closed.reply);
}

/**
 * `given`, with everything the answers file holds where it was closed for the ticket the run stands
 * at: a step that closed it and died before its run kept the finish left that to the next reply.
 */
export async function resumeClosing(
  sdk: AnswersSdk,
  given: InterviewReply,
  ticket: number | undefined,
  env: Env,
): Promise<InterviewReply> {
  const state = kept(env.run?.state, 'state file in its env');
  const { output: file } = await sdk.answers({ input: { state }, env });
  if (file.finished !== ticket) return given;
  return mergeAnswers(
    { ...given, ...(file.reply.finish === undefined ? {} : { finish: file.reply.finish }) },
    file.reply,
  );
}
