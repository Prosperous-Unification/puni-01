import type { PuniInspectionRepliesByNode } from './replies';

type Interview = PuniInspectionRepliesByNode['interview'];

export type PuniOwnerAnswerOrDeferral =
  | (Interview['answers'][number] & { readonly kind: 'answer' })
  | (Interview['defer'][number] & { readonly kind: 'defer' });

export type PuniOwnerAnswersAndDeferrals = Pick<Interview, 'answers' | 'defer' | 'order'>;

export function answersAndDeferralsInOrder({
  answers,
  defer,
  order = [],
}: PuniOwnerAnswersAndDeferrals): readonly PuniOwnerAnswerOrDeferral[] {
  const place = ({ id }: PuniOwnerAnswerOrDeferral): number => {
    const at = order.indexOf(id);
    return at === -1 ? order.length : at;
  };
  return [
    ...answers.map((entry) => ({ ...entry, kind: 'answer' as const })),
    ...defer.map((entry) => ({ ...entry, kind: 'defer' as const })),
  ].toSorted((left, right) => place(left) - place(right));
}

export function replyOfSaid(
  said: readonly PuniOwnerAnswerOrDeferral[],
): PuniOwnerAnswersAndDeferrals {
  const answers: Interview['answers'] = [];
  const defer: Interview['defer'] = [];
  let isMixed = false;
  for (const { kind, ...entry } of said) {
    if (kind === 'defer') {
      defer.push(entry);
    } else {
      isMixed ||= defer.length > 0;
      answers.push(entry);
    }
  }
  return { answers, defer, ...(isMixed ? { order: said.map(({ id }) => id) } : {}) };
}
