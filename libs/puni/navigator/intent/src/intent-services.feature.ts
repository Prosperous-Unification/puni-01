import { BasisIncomplete, readIntent, replacedBy, startIntent } from '@puni-monorepo/shared-intent';
import { judgeInspectionDocument } from '@puni-monorepo/shared-records';
import { refuseCall, type Services } from '@puni-monorepo/shared-service';
import { advance } from './advance';
import type { IntentLeaves, IntentRunServices, IntentStarted, IntentStartInput } from './contract';
import { nextOf } from './next';

/** Starts an intent; one that `navigator intent advance` could not read is refused. */
function start({ inspection: given, group, ...rest }: IntentStartInput): IntentStarted {
  const { path } = given.ref;
  const judged = judgeInspectionDocument(given.document);
  if ('problem' in judged) return refuseCall(`${path} holds no inspection: ${judged.problem}`);
  const inspection = { ref: given.ref, document: judged.document };
  const replaced = replacedBy(inspection.document, group);
  if ('problem' in replaced) return refuseCall(`${path} ${replaced.problem}`);
  const started = startIntent({ ...rest, inspection, replaces: replaced.refs, group });
  const read = readIntent(JSON.parse(JSON.stringify(started)));
  if ('problem' in read) return refuseCall(`no intent can be started: ${read.problem}`);
  return { intent: read.intent, next: nextOf(read.intent, read.settings.values) };
}

/**
 * The service of a run: `navigator intent start` starts the intent of an inspection, whose fitness
 * for one is the caller's to judge, on one of its groups. Where it cannot, it is refused.
 */
export function createIntentRunServices(): IntentRunServices {
  return {
    'navigator intent start': {
      name: 'navigator intent start',
      run: ({ input }) =>
        Promise.resolve().then(() => {
          try {
            return { output: start(input) };
          } catch (caught) {
            if (caught instanceof BasisIncomplete) return refuseCall(caught.message, caught);
            throw caught;
          }
        }),
    },
  };
}

/**
 * The service of the intent group. `navigator intent advance` takes one reply and reads nothing; an
 * intent, a stamp or a time it cannot use is refused.
 */
export function createIntentServices(): Services<IntentLeaves> {
  return {
    'navigator intent advance': {
      name: 'navigator intent advance',
      run: ({ input }) =>
        Promise.resolve().then(() => {
          const answer = advance(input);
          return answer.kind === 'fault' ? refuseCall(answer.reason) : { output: answer };
        }),
    },
  };
}
