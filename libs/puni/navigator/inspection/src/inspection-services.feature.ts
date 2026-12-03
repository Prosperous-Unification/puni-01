import { resolve } from 'node:path';
import { defectCall, refuseCall, type Services } from '@puni-monorepo/shared-service';
import { type } from 'arktype';
import { advance } from './advance';
import { answerEntry, finishedTicket, replyOf } from './answer-entries';
import type { AnswerInput, AnswersFiles, AnswerTaken, InspectionLeaves } from './contract';
import { AnswersFileUnusable } from './failures';

/**
 * Keeps one thing the owner said in `<state>.answers.jsonl`. An id that is there already changes
 * nothing. Once the run took a finish of a ticket, which the workflow that has it taken adds as an
 * entry `taken`, only what is said of a later ticket is kept.
 */
function keepAnswer(files: AnswersFiles, root: string, { state, entry }: AnswerInput): AnswerTaken {
  const read = answerEntry(entry);
  if (read instanceof type.errors) return refuseCall(`the answer is invalid: ${read.summary}`);
  if (read.kind === 'answer' && (read.choice === undefined) === (read.other === undefined)) {
    return refuseCall('an answer gives exactly one of choice and other');
  }
  const path = resolve(root, `${state}.answers.jsonl`);
  try {
    const entries = files.read(path);
    if (entries.some(({ id }) => id === read.id)) return { added: false, reply: replyOf(entries) };
    const finished = finishedTicket(entries);
    if (read.ticket <= finished) {
      return refuseCall(
        `the interview was finished at ticket ${String(finished)}, so nothing was kept; answer from a later ticket`,
      );
    }
    files.append(path, read);
    return { added: true, reply: replyOf([...entries, read]) };
  } catch (caught) {
    if (caught instanceof AnswersFileUnusable) return defectCall(caught.message, caught);
    throw caught;
  }
}

/**
 * The services of the inspection group. `navigator inspection advance` takes one reply and reads
 * nothing; an inspection, a stamp or a time it cannot use is refused. `navigator inspection answer`
 * keeps what the owner said beside the run's state file.
 */
export function createInspectionServices({
  answersFiles,
}: {
  readonly answersFiles: AnswersFiles;
}): Services<InspectionLeaves> {
  return {
    'navigator inspection advance': {
      name: 'navigator inspection advance',
      run: ({ input }) =>
        Promise.resolve().then(() => {
          const answer = advance(input);
          return answer.kind === 'fault' ? refuseCall(answer.reason) : { output: answer };
        }),
    },
    'navigator inspection answer': {
      name: 'navigator inspection answer',
      run: ({ input, env }) =>
        Promise.resolve().then(() => ({
          output: keepAnswer(answersFiles, env.workspace.root, input),
        })),
    },
  };
}
