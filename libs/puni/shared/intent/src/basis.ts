import { type PuniInspectionQuestion, standingAnswer } from '@puni-monorepo/shared-inspection';
import type { PuniInspectionDocument, PuniIntentDocument } from '@puni-monorepo/shared-records';
import { PuniBasisIncomplete } from './failures';

/** A question of the inspection with its answer, as an intent copies it. */
export type PuniIntentBasis = PuniIntentDocument['basis'][number];

/** The text of the option `id` of `question`, which must have it. */
function optionText({ id: question, options }: PuniInspectionQuestion, id: string | null): string {
  const option = options.find((known) => known.id === id);
  if (option === undefined) {
    throw new PuniBasisIncomplete({ details: { question, missing: `option ${id ?? 'or words'}` } });
  }
  return option.text;
}

/**
 * Every question of `inspection` that is not moot, with the owner's answer that stands, else what was assumed. A
 * question neither answered nor assumed is there without an answer.
 *
 * @throws PuniBasisIncomplete when an answer or an option the inspection names is not in it.
 */
export function basisOf({
  questions,
  answers,
  assumptions,
}: Pick<
  PuniInspectionDocument,
  'questions' | 'answers' | 'assumptions'
>): readonly PuniIntentBasis[] {
  return questions
    .filter(({ status }) => status !== 'moot')
    .map((question): PuniIntentBasis => {
      const { id, text, impact, status } = question;
      const asked = { question: id, text, ...(impact === undefined ? {} : { impact }) };
      // A question invalidated since keeps the owner's answer, which no assumption stands for.
      if (status === 'answered' || question.answer !== undefined) {
        const given = standingAnswer(question, answers);
        if (given === undefined) {
          throw new PuniBasisIncomplete({ details: { question: id, missing: 'answer' } });
        }
        const answer = given.other ?? optionText(question, given.choice);
        const note = given.note === undefined ? {} : { note: given.note };
        return { ...asked, by: 'owner', answer, ...note };
      }
      const assumed = assumptions.find((assumption) => assumption.question === id);
      return assumed === undefined
        ? { ...asked, by: 'nobody' }
        : { ...asked, by: 'assumption', answer: optionText(question, assumed.option) };
    });
}
