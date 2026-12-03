import { type InspectionReply, replyOfSaid, saidIn } from '@puni-monorepo/shared-inspection';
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

/** What the file holds that may be kept, and the last ticket it was closed for, with the finish of that. */
interface AnswersHeld {
  readonly reply: InterviewReply;
  readonly finished: number;
  readonly finish?: InterviewReply['finish'];
}

/** The part of the `puni.*` SDK that keeps a run's answers file. */
export interface AnswersSdk {
  readonly pin: Call<
    AnswersFile & { readonly ticket?: number | undefined },
    { readonly added: boolean }
  >;
  readonly answers: Call<AnswersFile, AnswersHeld>;
  readonly close: Call<
    AnswersFile & { readonly ticket: number; readonly reply: InterviewReply },
    AnswersHeld
  >;
}

/** The answers file of the run of `env`. */
function fileOf(roots: readonly string[], env: Env): AnswersFile {
  return { state: kept(env.run?.state, 'state file in its env'), roots };
}

/**
 * `given` with everything the closed answers file holds. What it alone holds was said before that; of
 * two finishes, the one that closed the file counts.
 */
function mergeAnswers(given: InterviewReply, file: AnswersHeld): InterviewReply {
  const filed = saidIn(file.reply);
  const ids = new Set(filed.map(({ id }) => id));
  const { finish = given.finish } = file;
  const { withheld } = file.reply;
  return {
    ...replyOfSaid([...saidIn(given).filter(({ id }) => !ids.has(id)), ...filed]),
    ...(finish === undefined ? {} : { finish }),
    ...(withheld === undefined ? {} : { withheld }),
  };
}

/**
 * Says in the answers file which paths no entry may name, for whoever adds one from another checkout,
 * and the newest `ticket` the run shows.
 */
export async function pinAnswers(
  sdk: AnswersSdk,
  ticket: number | undefined,
  roots: readonly string[],
  env: Env,
): Promise<void> {
  await sdk.pin({ input: { ...fileOf(roots, env), ticket }, env });
}

/**
 * Closes the answers file after a finish of `ticket` that `given` holds, and answers everything the
 * file then holds that may be kept. What of `given` it did not hold is in the mark that closes it, so
 * the file alone says what was taken.
 */
export async function closeAnswers(
  sdk: AnswersSdk,
  given: InterviewReply,
  ticket: number,
  roots: readonly string[],
  env: Env,
): Promise<InterviewReply> {
  const input = { ...fileOf(roots, env), ticket, reply: given };
  const { output: closed } = await sdk.close({ input, env });
  return mergeAnswers({ answers: [], defer: [] }, closed);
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
  return file.finished === ticket ? mergeAnswers(given, file) : given;
}
