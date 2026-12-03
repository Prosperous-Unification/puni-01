import { resolve } from 'node:path';
import { readInspection, startInspection } from '@puni-monorepo/shared-inspection';
import { leakIn } from '@puni-monorepo/shared-points';
import { defectCall, refuseCall, type Services } from '@puni-monorepo/shared-service';
import { type } from 'arktype';
import { advance } from './advance';
import { answerEntry, finishedTicket, replyOf } from './answer-entries';
import type {
  AnswerInput,
  AnswersFiles,
  AnswerTaken,
  InspectionLeaves,
  InspectionRunServices,
} from './contract';
import { AnswersFileUnusable } from './failures';
import { nextOf } from './next';

/**
 * Keeps one thing the owner said in `<state>.answers.jsonl`. An id that is there already changes
 * nothing. After a finish of a ticket, only what is said of a later ticket is taken.
 */
function keepAnswer(files: AnswersFiles, root: string, { state, entry }: AnswerInput): AnswerTaken {
  const read = answerEntry(entry);
  if (read instanceof type.errors) return refuseCall(`the answer is invalid: ${read.summary}`);
  if (read.kind === 'answer' && (read.choice === undefined) === (read.other === undefined)) {
    return refuseCall('an answer gives exactly one of choice and other');
  }
  const leak = leakIn(read, [root]);
  if (leak !== undefined) return refuseCall(`the answer is not kept: ${leak.problem}`);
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
 * The service that starts an inspection. A start whose document would be invalid is refused, as a
 * blank goal is.
 */
export function createInspectionRunServices(): InspectionRunServices {
  return {
    'navigator inspection start': {
      name: 'navigator inspection start',
      run: ({ input }) =>
        Promise.resolve().then(() => {
          const started = startInspection(input);
          const read = readInspection(JSON.parse(JSON.stringify(started)));
          if ('problem' in read) return refuseCall(`it cannot be inspected: ${read.problem}`);
          const { inspection, settings } = read;
          return { output: { inspection, next: nextOf(inspection, settings) } };
        }),
    },
  };
}

/**
 * The services of the inspection group. `navigator inspection advance` takes one reply and reads
 * nothing; an inspection, a stamp or a time it cannot use is refused. `navigator inspection answer`
 * keeps what the owner said beside the run's state file, but nothing a record may not hold, since
 * a kept entry is in every later reply.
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
