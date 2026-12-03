import type { InspectionReply } from './replies';

type Interview = InspectionReply['interview'];

/** One answer or deferral of the owner. */
export type Said =
  | (Interview['answers'][number] & { readonly kind: 'answer' })
  | (Interview['defer'][number] & { readonly kind: 'defer' });

/** The answers and deferrals of an interview's reply, and their order. */
export type SaidReply = Pick<Interview, 'answers' | 'defer' | 'order'>;

/** What `reply` holds in the order it was said: as its `order` names it, and then the rest, answers first. */
export function saidIn({ answers, defer, order = [] }: SaidReply): readonly Said[] {
  const place = ({ id }: Said): number => {
    const at = order.indexOf(id);
    return at === -1 ? order.length : at;
  };
  return [
    ...answers.map((entry) => ({ ...entry, kind: 'answer' as const })),
    ...defer.map((entry) => ({ ...entry, kind: 'defer' as const })),
  ].toSorted((left, right) => place(left) - place(right));
}

/** The reply that holds `said`, naming their order where a deferral came before an answer. */
export function replyOfSaid(said: readonly Said[]): SaidReply {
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
