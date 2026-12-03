import type { InspectionQuestion, InspectionReply } from '@puni-monorepo/shared-inspection';
import type { InspectSettings } from '@puni-monorepo/shared-planning';
import type { InspectionDocument } from '@puni-monorepo/shared-records';
import { optionProblems } from './new-questions';
import { changeQuestion } from './step';

type Revision = InspectionReply['ask']['revisions'][number];

/** `question` after `revision`: at its next version, so to be scored again unless it is moot. */
function revise(question: InspectionQuestion, revision: Revision): InspectionQuestion {
  const { kind, text, option } = revision;
  const revised = { ...question, version: question.version + 1 };
  if (kind === 'moot') return { ...revised, status: 'moot' };
  const status = question.status === 'invalidated' ? 'invalidated' : 'open';
  return kind === 'clarify'
    ? { ...revised, status, text }
    : {
        ...revised,
        status,
        options: [...question.options, ...(option === undefined ? [] : [option])],
      };
}

/** What is wrong with `revision` of the question of `document` it names, which the owner has not answered. */
function revisionProblems(
  document: InspectionDocument,
  revision: Revision,
  settings: InspectSettings,
): readonly string[] {
  const { question: id, kind, option } = revision;
  const question = document.questions.find((known) => known.id === id);
  if (question === undefined) return [`a revision names the unknown question ${id}`];
  if (question.status === 'moot') return [`a revision names ${id}, which is moot`];
  if ((kind === 'add-option') !== (option !== undefined)) {
    return [`the revision of ${id} must hold an option exactly when it adds one`];
  }
  if (option === undefined) return [];
  if (question.options.length >= settings.options.max) return [`${id} can take no more options`];
  return optionProblems(id, option, question.options.length, {
    groups: question.options.some(({ groups }) => groups !== undefined),
    reconciles: document.reconciles,
  });
}

/** `document` after `revisions`, the ones dropped because the owner answered their question, and what is wrong with the rest. */
export function applyRevisions(
  document: InspectionDocument,
  revisions: readonly Revision[],
  settings: InspectSettings,
): {
  readonly document: InspectionDocument;
  readonly dropped: readonly Revision[];
  readonly problems: readonly string[];
} {
  let revised = document;
  const dropped: Revision[] = [];
  const problems: string[] = [];
  for (const revision of revisions) {
    const question = revised.questions.find(({ id }) => id === revision.question);
    if (question?.answer !== undefined) {
      dropped.push(revision);
      continue;
    }
    const found = revisionProblems(revised, revision, settings);
    problems.push(...found);
    if (found.length > 0) continue;
    revised = changeQuestion(revised, revision.question, (known) => revise(known, revision));
  }
  return { document: revised, dropped, problems };
}
