import { resolve } from 'node:path';
import {
  CheckoutMissing,
  RegistryMissing,
  type RepositoryRegistryResource,
} from '@puni-monorepo/shared-checkout';
import { readInspection, startInspection } from '@puni-monorepo/shared-inspection';
import { leakIn } from '@puni-monorepo/shared-points';
import { defectCall, refuseCall, serviceOf, type Services } from '@puni-monorepo/shared-service';
import { canonicalJson } from '@puni-monorepo/shared-workflow';
import { type } from 'arktype';
import { advance } from './advance';
import {
  type AnswerEntry,
  closingMark,
  finishedTicket,
  entryOf,
  ownerEntry,
  pinnedRoots,
  replyOf,
} from './answer-entries';
import type {
  AnswerInput,
  AnswersFiles,
  AnswersKept,
  AnswerTaken,
  InspectionLeaves,
  InspectionRequirements,
  InspectionRunServices,
} from './contract';
import { AnswersFileUnusable } from './failures';
import { nextOf } from './next';

/** What `work` answers; an answers file that cannot be used is a defect. */
function withFile<Answer>(work: () => Answer): Answer {
  try {
    return work();
  } catch (caught) {
    if (caught instanceof AnswersFileUnusable) return defectCall(caught.message, caught);
    throw caught;
  }
}

/**
 * The directories whose paths no answer may name: the one it is given in and, where that is in a
 * governed pair, both repositories. Anywhere else there is no pair to name.
 */
function answerRoots(registry: RepositoryRegistryResource, cwd: string): readonly string[] {
  try {
    const found = registry.locate(cwd);
    return [cwd, found.root, registry.resolve(found, 'system-records').root];
  } catch (caught) {
    if (caught instanceof RegistryMissing || caught instanceof CheckoutMissing) return [cwd];
    throw caught;
  }
}

/** The answers file beside `state`, from `root`. */
const answersFileOf = (root: string, state: string) => resolve(root, `${state}.answers.jsonl`);

/**
 * Keeps one thing the owner said in `<state>.answers.jsonl`, which the run marks before it asks them
 * anything. The same thing under the same id changes nothing; another is refused. What names a path the run pinned, or one of where the owner says it, is refused. Once the
 * run took a finish of a ticket, as its mark says, only what is said of a later ticket is kept.
 * Reading, deciding and adding are one step, which other processes wait for.
 */
function keepAnswer(
  { answersFiles, checkoutRegistry }: InspectionRequirements,
  root: string,
  { state, entry }: AnswerInput,
): AnswerTaken {
  const read = ownerEntry(entry);
  if (read instanceof type.errors) return refuseCall(`the answer is invalid: ${read.summary}`);
  if (read.kind === 'answer' && (read.choice === undefined) === (read.other === undefined)) {
    return refuseCall('an answer gives exactly one of choice and other');
  }
  const path = answersFileOf(root, state);
  return withFile(() => {
    if (pinnedRoots(answersFiles.read(path)).length === 0) {
      return refuseCall(
        `the answer is not kept: ${state} is no run that has asked its owner anything`,
      );
    }
    return answersFiles.update(path, (entries, add) => {
      const roots = [...pinnedRoots(entries), ...answerRoots(checkoutRegistry, root)];
      const replied = (all: readonly AnswerEntry[]) => replyOf(all, pinnedRoots(entries));
      const held = entryOf(entries, read.id);
      if (held !== undefined) {
        return canonicalJson(held) === canonicalJson(read)
          ? { added: false, reply: replied(entries) }
          : refuseCall(`the id ${read.id} was used for something else; say this under a new id`);
      }
      const leak = leakIn(read, roots);
      if (leak !== undefined) return refuseCall(`the answer is not kept: ${leak.problem}`);
      const finished = finishedTicket(entries);
      if (read.ticket <= finished) {
        return refuseCall(
          `the interview was finished at ticket ${String(finished)}, so nothing was kept; answer from a later ticket, or submit the last reply again if the run still shows that one`,
        );
      }
      add(read);
      return { added: true, reply: replied([...entries, read]) };
    });
  });
}

/**
 * The services of a run. `navigator inspection pin` marks in its answers file the directories whose
 * paths no entry may name. `navigator inspection answers` reads that file. `navigator inspection close`
 * marks it closed after a finish the run takes, once however often it is called. Both answer only what
 * a record may hold. `navigator inspection start` starts an inspection; one whose document would be
 * invalid is refused, as a blank goal is.
 */
export function createInspectionRunServices({
  answersFiles,
}: {
  readonly answersFiles: AnswersFiles;
}): InspectionRunServices {
  const keptOf = (entries: readonly AnswerEntry[], roots: readonly string[]): AnswersKept => ({
    reply: replyOf(entries, roots),
    finished: finishedTicket(entries),
  });
  return {
    'navigator inspection pin': serviceOf('navigator inspection pin', (root, { state, roots }) =>
      withFile(() =>
        answersFiles.update(answersFileOf(root, state), (entries, add) => {
          const pinned = pinnedRoots(entries);
          const added = roots.some((path) => !pinned.includes(path));
          if (added) add({ kind: 'pinned', roots: [...roots] });
          return { added };
        }),
      ),
    ),
    'navigator inspection answers': serviceOf(
      'navigator inspection answers',
      (root, { state, roots }) => {
        const entries = withFile(() => answersFiles.read(answersFileOf(root, state)));
        return keptOf(entries, roots);
      },
    ),
    'navigator inspection close': serviceOf(
      'navigator inspection close',
      (root, { state, ticket, finish, roots }) =>
        withFile(() =>
          answersFiles.update(answersFileOf(root, state), (entries, add) => {
            if (finishedTicket(entries) >= ticket) return keptOf(entries, roots);
            const mark = closingMark(entries, ticket, finish, roots);
            add(mark);
            return keptOf([...entries, mark], roots);
          }),
        ),
    ),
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
export function createInspectionServices(
  requirements: InspectionRequirements,
): Services<InspectionLeaves> {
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
          output: keepAnswer(requirements, env.workspace.root, input),
        })),
    },
  };
}
