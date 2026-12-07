import { nobodyIsAsked, type PuniOutcomeSettings } from '@puni-monorepo/shared-planning';
import type { PuniInspectionDocument } from '@puni-monorepo/shared-records';
import { confidenceOf, isBlocker } from './measures';
import { standingAnswer, unassessedAnswers } from './questions';

/** How an inspection ends, whether an intent may follow from it, and why it ends so. */
export interface PuniInspectionOutcome {
  readonly outcome: PuniInspectionDocument['outcome'];
  readonly promotes: boolean;
  readonly reasons: readonly string[];
}

/** Whether the owner chose one of the options that group plans. */
function isGrouped({ questions, answers }: PuniInspectionDocument): boolean {
  return questions.some((question) => {
    if (question.status !== 'answered') return false;
    const choice = standingAnswer(question, answers)?.choice;
    return question.options.some(({ id, groups }) => groups !== undefined && id === choice);
  });
}

/** What keeps a `document` nobody rejected from being conclusive. */
function doubtsOf(
  document: PuniInspectionDocument,
  settings: PuniOutcomeSettings,
): readonly string[] {
  const { questions, leftRounds, decision, tickets } = document;
  const confidence = confidenceOf(questions);
  const blockers = questions
    .filter((question) => isBlocker(question, settings))
    .map(({ id }) => id);
  const waiting = unassessedAnswers(document).length;
  const doubts: readonly (readonly [boolean, string])[] = [
    [decision === undefined, 'nobody decided to proceed'],
    [
      questions.length === 0 && decision?.by === 'agent',
      'no question was asked, and nobody was there to say so',
    ],
    [
      decision?.by === 'agent' && !nobodyIsAsked(settings),
      'an agent decided, and its settings ask the owner',
    ],
    [
      decision?.by === 'owner' && !tickets.some(({ number }) => number === decision.ticket),
      'its owner decided at no ticket it has',
    ],
    [
      confidence < settings.threshold,
      `confidence ${confidence.toFixed(2)} is below ${String(settings.threshold)}`,
    ],
    [blockers.length > 0, `still blocking: ${blockers.join(', ')}`],
    [waiting > 0, `answers not reassessed: ${String(waiting)}`],
    [leftRounds.at(-1)?.reason === 'gate', 'the rounds ended at the gate'],
    [leftRounds.some(({ reason }) => reason === 'stuck'), 'a round was stuck'],
    [settings.reconcile && !isGrouped(document), 'which plans belong together was not answered'],
  ];
  return doubts.flatMap(([holds, why]) => (holds ? [why] : []));
}

/**
 * The outcome of an inspection, for its closing summary and for whatever builds on its record. Only
 * `concluded` promotes it. A conflict comes first: the record then changes nothing, whatever was
 * decided.
 */
export function outcomeOf(
  document: PuniInspectionDocument,
  settings: PuniOutcomeSettings,
): PuniInspectionOutcome {
  const { decision, conflict, reason = 'it was filed as a conflict' } = document;
  const ends = (outcome: PuniInspectionDocument['outcome'], reasons: readonly string[]) => ({
    outcome,
    promotes: outcome === 'concluded',
    reasons,
  });
  if (conflict !== undefined || document.outcome === 'conflict') {
    return ends('conflict', [conflict ?? reason]);
  }
  if (decision?.verdict === 'abandon') return ends('abandoned', [decision.reason]);
  if (decision?.verdict === 'reject') return ends('rejected', [decision.reason]);
  const doubts = doubtsOf(document, settings);
  return doubts.length === 0 ? ends('concluded', []) : ends('inconclusive', doubts);
}
