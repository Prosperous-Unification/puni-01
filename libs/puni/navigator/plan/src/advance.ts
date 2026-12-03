import { type Plan, readPlan } from '@puni-monorepo/shared-plan';
import { judgePlanDocument, judgeTurn } from '@puni-monorepo/shared-records';
import { nextOf, type PlanNext } from './next';
import { type PlanProblem, take } from './taking';

/**
 * One reply to take: a `Plan`, the reply, its `StoredStamp` without an id, and the time as an ISO 8601
 * instant. All of it is checked, since a workflow's state or a command line gives it.
 */
export interface AdvanceInput {
  readonly plan: unknown;
  readonly reply: unknown;
  readonly stamp: unknown;
  readonly at: unknown;
}

/** The next plan and where it leads, or everything the reply must change. */
export type Advanced =
  | { readonly kind: 'advanced'; readonly plan: Plan; readonly next: PlanNext }
  | { readonly kind: 'refused'; readonly problems: readonly PlanProblem[] };

/** What no change to a reply can mend: the plan, its stamp or the time is wrong. */
export interface AdvanceFault {
  readonly kind: 'fault';
  readonly reason: string;
}

/**
 * Takes one reply: judges it, and answers the next plan and where it leads. It decides every route
 * and reads nothing, so the same input always has the same answer.
 */
export function advance({
  plan: givenPlan,
  reply,
  ...given
}: AdvanceInput): Advanced | AdvanceFault {
  const fault = (reason: string): AdvanceFault => ({ kind: 'fault', reason });
  const read = readPlan(givenPlan);
  if ('problem' in read) return fault(`the plan cannot be read: ${read.problem}`);
  const { settings, plan } = read;
  const { document, work } = plan;
  if (work.next === 'file') return fault('the plan takes no more replies: it is to be filed');
  const judged = judgeTurn(given, work.next, document.rounds.length);
  if ('problem' in judged) return fault(judged.problem);
  const { turn } = judged;
  if (work.next === 'review' && turn.stamp.made.kind === 'performed') {
    return fault('an agent made the reply of review, which is for a person to make');
  }
  const kept = {
    ...document,
    run: { ...document.run, endedAt: turn.at },
    rounds: [...document.rounds, turn.stamp],
  };
  const step = take({ plan: { ...plan, document: kept }, settings, turn }, work.next, reply);
  if ('problems' in step) return { kind: 'refused', problems: step.problems };
  const next = judgePlanDocument(step.document);
  if ('problem' in next) return fault(`the next document is invalid: ${next.problem}`);
  return { kind: 'advanced', plan: step, next: nextOf(step, settings.values) };
}
