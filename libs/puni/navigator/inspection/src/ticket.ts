import {
  chanceOf,
  type InspectionAnswer,
  type InspectionQuestion,
  isBlocker,
  isLive,
  lossOf,
} from '@puni-monorepo/shared-inspection';
import type { InspectSettings } from '@puni-monorepo/shared-planning';
import { compareImportance } from '@puni-monorepo/shared-points';
import type { InspectionDocument } from '@puni-monorepo/shared-records';
import { sha256 } from '@puni-monorepo/shared-workflow';
import { ordinalOf, without } from './step';

/**
 * How the ticket an answer names showed its question. A settled question stays on the tickets after
 * the one that showed it, so with `settled` the last one before counts too.
 */
export function shownEntry(
  tickets: InspectionDocument['tickets'],
  { ticket, question }: Pick<InspectionAnswer, 'ticket' | 'question'>,
  settled: boolean,
): InspectionDocument['tickets'][number]['shown'][number] | undefined {
  return tickets
    .filter(({ number }) => number === ticket || (settled && number < ticket))
    .flatMap(({ shown }) => shown)
    .findLast((entry) => entry.question === question);
}

/** The questions of `questions` whose options the question `id` assumes. */
function assumedBy(
  questions: readonly InspectionQuestion[],
  { assumes }: Pick<InspectionQuestion, 'assumes'>,
): readonly InspectionQuestion[] {
  return questions.filter(({ options }) => options.some(({ id }) => assumes.includes(id)));
}

/** How many questions, one built on the next, the question `id` is built on. */
export function assumptionDepth(questions: readonly InspectionQuestion[], id: string): number {
  const question = questions.find((known) => known.id === id);
  if (question === undefined) return 0;
  const below = assumedBy(questions, question);
  return Math.max(0, ...below.map((assumed) => 1 + assumptionDepth(questions, assumed.id)));
}

/**
 * The live questions in the order the owner is asked: blockers, then by `interview.order`, then the
 * lower id; but none before one it assumes.
 */
export function rankQuestions(
  questions: readonly InspectionQuestion[],
  settings: InspectSettings,
): readonly InspectionQuestion[] {
  const order = (left: InspectionQuestion, right: InspectionQuestion) =>
    Number(isBlocker(right, settings)) - Number(isBlocker(left, settings)) ||
    (settings.interview.order === 'loss'
      ? lossOf(right) - lossOf(left)
      : compareImportance(
          { impact: left.impact, confidence: chanceOf(left) },
          { impact: right.impact, confidence: chanceOf(right) },
        )) ||
    ordinalOf(left.id) - ordinalOf(right.id);
  const waiting = questions.filter(isLive).toSorted(order);
  const ranked: InspectionQuestion[] = [];
  const place = (question: InspectionQuestion): void => {
    const at = waiting.indexOf(question);
    if (at === -1) return;
    waiting.splice(at, 1);
    for (const assumed of assumedBy(questions, question).toSorted(order)) place(assumed);
    ranked.push(question);
  };
  for (let next = waiting[0]; next !== undefined; next = waiting[0]) place(next);
  return ranked;
}

/**
 * The questions to audit of `skipped`, which the ticket would not show: those audited before, then
 * as many as the setting still allows, picked by `seed`.
 */
function pickAudited(
  { tickets }: InspectionDocument,
  skipped: readonly InspectionQuestion[],
  seed: number,
  limit: number,
): ReadonlySet<string> {
  const earlier = new Set(
    tickets.flatMap(({ shown }) => shown.filter((s) => s.audited).map((s) => s.question)),
  );
  const again = skipped.filter(({ id }) => earlier.has(id)).map(({ id }) => id);
  const fresh = skipped
    .filter(({ id }) => !earlier.has(id))
    .map(({ id }) => ({ id, draw: sha256(`${String(seed)} ${id}`) }))
    .toSorted((left, right) => (left.draw < right.draw ? -1 : 1))
    .slice(0, Math.max(0, limit - earlier.size))
    .map(({ id }) => id);
  return new Set([...again, ...fresh]);
}

/**
 * `document` with a new ticket for the owner, which every open notice is now shown on. Whatever the
 * owner decided before is withdrawn: they see this first and finish again.
 */
export function openTicket(
  document: InspectionDocument,
  at: string,
  settings: InspectSettings,
): InspectionDocument {
  const { mode, top, audit } = settings.interview;
  const number = document.tickets.length + 1;
  const seed = Number.parseInt(sha256(`${document.run.id} ${String(number)}`).slice(0, 8), 16);
  const ranked = mode === 'none' ? [] : rankQuestions(document.questions, settings);
  const noticed = new Set(
    document.notices.filter(({ closedBy }) => closedBy === undefined).map((n) => n.question),
  );
  const selected = ranked.filter(
    ({ id }, index) => mode === 'all' || index < top || noticed.has(id),
  );
  const skipped = ranked.filter((question) => !selected.includes(question));
  const audited = pickAudited(document, skipped, seed, audit);
  const shown = ranked
    .filter((question) => selected.includes(question) || audited.has(question.id))
    .map(({ id, version }, index) => ({
      question: id,
      version,
      rank: index + 1,
      audited: audited.has(id),
    }));
  return {
    ...without(document, 'decision'),
    tickets: [...document.tickets, { number, at, seed, shown }],
    notices: document.notices.map((notice) =>
      notice.closedBy === undefined ? { ...notice, shown: notice.shown ?? number } : notice,
    ),
  };
}
