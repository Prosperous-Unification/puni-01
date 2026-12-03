import type { InspectionQuestion, InspectionReply } from '@puni-monorepo/shared-inspection';
import { standingAnswer } from '@puni-monorepo/shared-inspection';
import type { InspectSettings } from '@puni-monorepo/shared-planning';
import type { InspectionDocument } from '@puni-monorepo/shared-records';

type NewQuestion = InspectionReply['ask']['questions'][number];
type NewOption = NewQuestion['options'][number];
type Groups = NonNullable<NewOption['groups']>;

/** The letters of the option at `index`: `a` to `z`, then `aa`. */
function lettersOf(index: number): string {
  const last = String.fromCodePoint(97 + (index % 26));
  return index < 26 ? last : `${lettersOf(Math.floor(index / 26) - 1)}${last}`;
}

/** What keeps `groups`, which the option `id` offers, from sorting every plan into one group. */
function groupProblems(
  id: string,
  groups: Groups,
  reconciles: InspectionDocument['reconciles'],
): readonly string[] {
  const key = ({ path, digest }: { path: string; digest: string }) => `${path}@${digest}`;
  const known = reconciles.map(key);
  const named = groups.flatMap(({ sources }) => sources.map(key));
  const problems = groups.flatMap((group, index) => [
    ...(group.id === `G${String(index + 1)}`
      ? []
      : [`the group ${group.id} of ${id} must be G${String(index + 1)}`]),
    ...(group.sources.length === 0 ? [`the group ${group.id} of ${id} has no plan`] : []),
    ...(group.keep === true && group.sources.length !== 1
      ? [`the group ${group.id} of ${id} keeps a plan, so it holds exactly one`]
      : []),
  ]);
  if (named.some((plan) => !known.includes(plan))) {
    problems.push(`${id} groups a plan that was not loaded`);
  }
  if (new Set(named).size !== named.length) problems.push(`${id} groups a plan twice`);
  if (known.some((plan) => !named.includes(plan))) problems.push(`${id} leaves a plan out`);
  return problems;
}

/** What is wrong with `option`, the one at `index` of the question `question`, all of whose options group plans or none. */
export function optionProblems(
  question: string,
  option: NewOption,
  index: number,
  { groups: mustGroup, reconciles }: { groups: boolean } & Pick<InspectionDocument, 'reconciles'>,
): readonly string[] {
  const expected = `${question}.${lettersOf(index)}`;
  const problems = option.id === expected ? [] : [`the option ${option.id} must be ${expected}`];
  if ((option.groups !== undefined) !== mustGroup) {
    problems.push(
      mustGroup ? `${option.id} must group the plans too` : `${option.id} may not group plans`,
    );
  }
  return option.groups === undefined || !mustGroup
    ? problems
    : [...problems, ...groupProblems(option.id, option.groups, reconciles)];
}

/** The questions `asked` assumes an option of, among `all`. */
function assumedBy(
  asked: Pick<NewQuestion, 'assumes'>,
  all: readonly NewQuestion[],
): NewQuestion[] {
  return all.filter(({ options }) => options.some(({ id }) => asked.assumes.includes(id)));
}

/** Whether `asked` assumes itself, through any of `all`. */
function isCircular(asked: NewQuestion, all: readonly NewQuestion[]): boolean {
  const seen = new Set<string>();
  const pending = [asked];
  for (let at = pending.pop(); at !== undefined; at = pending.pop()) {
    for (const assumed of assumedBy(at, all)) {
      if (assumed.id === asked.id) return true;
      if (!seen.has(assumed.id)) pending.push(assumed);
      seen.add(assumed.id);
    }
  }
  return false;
}

/** What is wrong with the option `assumed` as something the question `by` is built on. */
function assumptionProblem(
  by: string,
  assumed: string,
  document: InspectionDocument,
  asked: readonly NewQuestion[],
): string | undefined {
  const has = ({ options }: Pick<NewQuestion, 'options'> | InspectionQuestion) =>
    options.some(({ id }) => id === assumed);
  if (asked.some(has)) return undefined;
  const question = document.questions.find(has);
  if (question === undefined) return `${by} assumes ${assumed}, which is no option`;
  if (question.status === 'moot') return `${by} assumes ${assumed}, whose question is moot`;
  const answer = standingAnswer(question, document.answers);
  return answer !== undefined && answer.choice !== assumed
    ? `${by} assumes ${assumed}, which the owner did not choose`
    : undefined;
}

/** What is wrong with the questions `asked` as additions to `document`. */
export function questionProblems(
  document: InspectionDocument,
  asked: readonly NewQuestion[],
  settings: InspectSettings,
): readonly string[] {
  const { min, max } = settings.options;
  const grouping = [...document.questions, ...asked].filter(({ options }) =>
    options.some(({ groups }) => groups !== undefined),
  );
  const problems = asked.flatMap((question, index) => {
    const { id, options } = question;
    const expected = `Q${String(document.questions.length + index + 1)}`;
    const groups = settings.reconcile && options.some((option) => option.groups !== undefined);
    return [
      ...(id === expected ? [] : [`the question ${id} must be ${expected}`]),
      ...(options.length >= min && options.length <= max
        ? []
        : [`${id} needs ${String(min)} to ${String(max)} options`]),
      ...options.flatMap((option, at) =>
        optionProblems(id, option, at, { groups, reconciles: document.reconciles }),
      ),
      ...question.facts
        .filter((fact) => !document.facts.some((known) => known.id === fact))
        .map((fact) => `${id} names the unknown fact ${fact}`),
      ...question.assumes.flatMap(
        (assumed) => assumptionProblem(id, assumed, document, asked) ?? [],
      ),
      ...(isCircular(question, asked) ? [`${id} assumes itself`] : []),
    ];
  });
  return grouping.length > 1 ? [...problems, 'more than one question groups the plans'] : problems;
}

/** `document` with `asked` added, not scored yet. */
export function addQuestions(
  document: InspectionDocument,
  asked: readonly NewQuestion[],
  origin: 'round' | 'reassessment',
): InspectionDocument {
  const added = asked.map((question): InspectionQuestion => ({
    ...question,
    version: 1,
    status: 'open',
    origin,
    history: [],
  }));
  return { ...document, questions: [...document.questions, ...added] };
}
