import { type } from 'arktype';
import type { DraftProblem } from './draft-problem';

const text = 'string > 0';

/** The record values a draft replies. */
export const recordReply = type({ '+': 'reject', title: text, topics: text, summary: text });

/** What a part of a draft replies it traces. Only the goal is referred to without an id. */
export const tracesReply = type({
  '+': 'reject',
  kind: "'goal' | 'question' | 'constraint' | 'requirement' | 'decision'",
  'id?': text,
}).array();

type Trace = (typeof tracesReply.infer)[number];

/** The references of `traced` to what is not in `known`, the ids of each kind. */
export function unresolvedTraces(
  traced: readonly { readonly id: string; readonly traces: readonly Trace[] }[],
  known: Readonly<Record<Exclude<Trace['kind'], 'goal'>, readonly string[]>>,
): readonly DraftProblem<'unresolved-reference'>[] {
  const resolves = ({ kind, id }: Trace) =>
    kind === 'goal' ? id === undefined : id !== undefined && known[kind].includes(id);
  return traced.flatMap(({ id, traces }) =>
    traces
      .filter((trace) => !resolves(trace))
      .map((trace) => ({
        code: 'unresolved-reference' as const,
        reason: `${id} traces the ${trace.kind} ${trace.id ?? 'without an id'}, which is not there`,
      })),
  );
}
