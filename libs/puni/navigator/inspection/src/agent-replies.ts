import {
  type Inspection,
  type InspectionReply,
  needsScore,
  unassessedAnswers,
} from '@puni-monorepo/shared-inspection';
import type { InspectSettings } from '@puni-monorepo/shared-planning';
import { judgeScores, mismatch } from '@puni-monorepo/shared-points';
import { type InspectionDocument, judgeRecordValues } from '@puni-monorepo/shared-records';
import { addQuestions, questionProblems } from './new-questions';
import { applyRevisions } from './revisions';
import {
  isFinished,
  keepRound,
  leaveRounds,
  nobodyIsAsked,
  roundsReopen,
  routeScored,
  scoresAreDue,
} from './routes';
import { addNotice, changeQuestion, type Step, type Turn, without, workOf } from './step';

type AskReply = InspectionReply['ask'];

/** The most characters of what a source showed that a fact keeps. */
const observedLimit = 500;

/** What is wrong with the facts of `reply`. */
function factProblems(document: InspectionDocument, { facts }: AskReply): readonly string[] {
  return facts.flatMap(({ id, sources }, index) => {
    const expected = `F${String(document.facts.length + index + 1)}`;
    return [
      ...(id === expected ? [] : [`the fact ${id} must be ${expected}`]),
      ...(sources.length === 0 ? [`the fact ${id} names no source`] : []),
      ...sources.flatMap(({ at, observed = '' }) =>
        observed.length > observedLimit
          ? [
              `what ${at} showed is ${String(observed.length)} characters; keep at most ${String(observedLimit)}`,
            ]
          : [],
      ),
      ...sources.flatMap(({ at, digest }) =>
        digest === undefined || /^[0-9a-f]{64}$/u.test(digest)
          ? []
          : [`the digest of ${at} is not a SHA-256 in lower-case hex`],
      ),
    ];
  });
}

/** What is wrong with how much `reply` asks, or with asking at all when it is stuck. */
function roundProblems(
  { rounds, facts }: InspectionDocument,
  reply: AskReply,
  settings: InspectSettings,
): readonly string[] {
  const { questions, revisions, saturated, stuck } = reply;
  if (stuck !== undefined) {
    return questions.length + revisions.length === 0
      ? []
      : ['a stuck reply has no questions and no revisions'];
  }
  const { min, max } = settings.questions;
  const groups = questions.some(({ options }) => options.some((option) => option.groups));
  return [
    ...(rounds.length === 0 && facts.length + reply.facts.length === 0
      ? ['the first round needs a fact']
      : []),
    ...(questions.length > max ? [`a round asks at most ${String(max)} questions`] : []),
    ...(questions.length < min && !saturated
      ? [`a round that is not saturated asks at least ${String(min)} questions`]
      : []),
    ...(settings.reconcile && rounds.length === 0 && !groups
      ? ['the first round must ask which plans belong together']
      : []),
  ];
}

/** Takes the reply of `ask`: one round's facts, questions and revisions, or why there can be none. */
export function takeAsk(inspection: Inspection, reply: AskReply, turn: Turn): Step {
  const { settings, stamp } = turn;
  const { document } = inspection;
  const withFacts = { ...document, facts: [...document.facts, ...reply.facts] };
  const revised = applyRevisions(withFacts, reply.revisions, settings);
  const problems = [
    ...factProblems(document, reply),
    ...roundProblems(document, reply, settings),
    ...revised.problems,
    ...revised.dropped.map(({ question }) => `${question} was answered by the owner`),
    ...questionProblems(revised.document, reply.questions, settings),
  ];
  if (problems.length > 0) return { problems };
  const asked = addQuestions(revised.document, reply.questions, 'round');
  if (reply.stuck !== undefined) {
    const left = leaveRounds(
      keepRound(asked, { stamps: [stamp.id], revisions: [] }, settings),
      'stuck',
    );
    const told = addNotice(left, { kind: 'stuck', text: reply.stuck });
    return { document: told, work: {}, to: nobodyIsAsked(settings) ? 'file' : 'interview' };
  }
  const { saturated, revisions } = reply;
  const asking = { stamp: stamp.id, saturated, revisions };
  if (scoresAreDue(asked)) return { document: asked, work: { asking }, to: 'assess' };
  return { ...routeScored(asked, asking, settings), work: {} };
}

/** Takes the reply of `assess`: the score of every question that waits for one, and the direction. */
export function takeAssess(
  inspection: Inspection,
  { scores, direction }: InspectionReply['assess'],
  { settings, stamp }: Turn,
): Step {
  const asked = inspection.document.questions.filter(needsScore);
  const judged = judgeScores(asked, scores);
  if (judged.problem !== undefined) return { problems: [judged.problem] };
  let document = inspection.document;
  for (const [index, { id }] of asked.entries()) {
    const score = judged.value[index];
    if (score === undefined) continue;
    const forecast = {
      options: score.forecast.map(({ option, chance }) => ({ option, chance })),
      other: score.other,
    };
    document = changeQuestion(document, id, (question) => ({
      ...without(question, 'recommended'),
      ...(score.recommended === undefined ? {} : { recommended: score.recommended }),
      impact: score.impact,
      rationale: score.rationale,
      forecast,
      status: question.status === 'deferred' ? 'deferred' : 'open',
      version: question.version + 1,
      history: [...question.history, { version: question.version + 1, forecast, stamp: stamp.id }],
    }));
  }
  document = { ...document, direction: direction.rationale };
  const { asking } = inspection.work;
  return { ...routeScored(document, asking, settings, direction, stamp.id), work: {} };
}

/** Takes the reply of `reassess`: what the answers since the last one change. */
export function takeReassess(
  inspection: Inspection,
  reply: InspectionReply['reassess'],
  { settings, stamp }: Turn,
): Step {
  const { document } = inspection;
  const waiting = unassessedAnswers(document).map(({ id }) => id);
  const revised = applyRevisions(document, reply.revisions, settings);
  const answers = reply.changes.map(({ answer }) => answer);
  const problems = [
    mismatch(reply.covers, waiting, 'covers') ?? [],
    mismatch(answers, waiting, 'changes') ?? [],
    revised.problems,
    questionProblems(revised.document, reply.questions, settings),
  ].flat();
  if (problems.length > 0) return { problems };
  let next = addQuestions(revised.document, reply.questions, 'reassessment');
  for (const { answer, changesPlan, why } of reply.changes) {
    const question = document.answers.find(({ id }) => id === answer)?.question;
    if (changesPlan && question !== undefined) {
      next = addNotice(next, { kind: 'plan-changes', text: why, question, answer });
    }
  }
  const { dropped } = revised;
  const revisions = reply.revisions.filter((revision) => !dropped.includes(revision));
  next = {
    ...next,
    reassessments: [
      ...next.reassessments,
      { covers: reply.covers, revisions, dropped, changes: reply.changes, stamp: stamp.id },
    ],
  };
  const work = workOf(inspection);
  if (scoresAreDue(next)) return { document: next, work, to: 'assess' };
  if (roundsReopen(next, settings)) return { document: next, work, to: 'ask' };
  return { document: next, work, to: isFinished(next) ? 'conclude' : 'interview' };
}

/** Takes the reply of `conclude`. Its verdict counts only where the owner gave none. */
export function takeConclude(
  { document }: Inspection,
  { verdict, direction, record }: InspectionReply['conclude'],
): Step {
  const named = judgeRecordValues('inspection', record);
  if ('problems' in named) return named;
  const decision = document.decision ?? { by: 'agent', verdict, reason: direction };
  return {
    document: { ...document, direction, decision },
    work: { record: named.record },
    to: 'file',
  };
}
