import type { InspectionReply } from '@puni-monorepo/shared-inspection';
import type { Env, ServiceCall } from '@puni-monorepo/shared-service';
import { kept } from './closing';

type InterviewReply = InspectionReply['interview'];

/** One SDK call as a workflow sees it: its bag in, its output out. */
type Call<Input, Output> = (call: ServiceCall<Input>) => Promise<{ readonly output: Output }>;

/** The answers file of a run, by its state file, and the paths no entry of it may name. */
interface AnswersFile {
  readonly state: string;
  readonly roots: readonly string[];
}

/** What the file holds that may be kept, and the last ticket it was closed for. */
interface AnswersHeld {
  readonly reply: InterviewReply;
  readonly finished: number;
}

/** The part of the `puni.*` SDK that keeps a run's answers file. */
export interface AnswersSdk {
  readonly pin: Call<AnswersFile, { readonly added: boolean }>;
  readonly answers: Call<AnswersFile, AnswersHeld>;
  readonly close: Call<
    AnswersFile & { readonly ticket: number; readonly finish?: InterviewReply['finish'] },
    AnswersHeld
  >;
}

/** The answers file of the run of `env`. */
function fileOf(roots: readonly string[], env: Env): AnswersFile {
  return { state: kept(env.run?.state, 'state file in its env'), roots };
}

/**
 * `given` with everything the answers file holds. Of a question the file says something of, only that
 * counts; and of two finishes of a ticket, the file's, which is the later.
 */
function mergeAnswers(given: InterviewReply, filed: InterviewReply): InterviewReply {
  const ids = new Set(filed.answers.map(({ id }) => id));
  const said = new Set([...filed.answers, ...filed.defer].map(({ question }) => question));
  const finish = filed.finish?.ticket === given.finish?.ticket ? filed.finish : given.finish;
  const { withheld } = filed;
  return {
    answers: [...given.answers.filter(({ id }) => !ids.has(id)), ...filed.answers],
    defer: [...given.defer.filter(({ question }) => !said.has(question)), ...filed.defer],
    ...(finish === undefined ? {} : { finish }),
    ...(withheld === undefined ? {} : { withheld }),
  };
}

/** Says in the answers file which paths no entry may name, for whoever adds one from another checkout. */
export async function pinAnswers(
  sdk: AnswersSdk,
  roots: readonly string[],
  env: Env,
): Promise<void> {
  await sdk.pin({ input: fileOf(roots, env), env });
}

/**
 * Closes the answers file after a finish of `ticket` that `given` holds, and answers `given` with
 * everything the file then holds that may be kept. The mark that closes it holds the finish, so the
 * file alone says what was taken.
 */
export async function closeAnswers(
  sdk: AnswersSdk,
  given: InterviewReply,
  ticket: number,
  roots: readonly string[],
  env: Env,
): Promise<InterviewReply> {
  const { finish } = given;
  const input = { ...fileOf(roots, env), ticket, ...(finish === undefined ? {} : { finish }) };
  const { output: closed } = await sdk.close({ input, env });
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
  roots: readonly string[],
  env: Env,
): Promise<InterviewReply> {
  const { output: file } = await sdk.answers({ input: fileOf(roots, env), env });
  if (file.finished !== ticket) return given;
  return mergeAnswers(
    { ...given, ...(file.reply.finish === undefined ? {} : { finish: file.reply.finish }) },
    file.reply,
  );
}
