import type { DraftProblem } from '@puni-monorepo/shared-drafting';
import type { IntentBasis, IntentDraftReply } from '@puni-monorepo/shared-intent';
import {
  type IntentDraft,
  judgeIntentDraft,
  judgeRecordValues,
} from '@puni-monorepo/shared-records';

/**
 * What can be wrong with a draft: `form`, an id or figure its document cannot keep; `record-value`,
 * something it cannot be filed under; and what each other name says.
 */
export type DraftCode =
  | 'form'
  | 'record-value'
  | 'must-without-scenario'
  | 'unresolved-reference'
  | 'untraced-question'
  | 'repeated-id';

type Problem = DraftProblem<DraftCode>;
type Trace = IntentDraftReply['nonGoals'][number]['traces'][number];

/** Everything in `draft` that has an id. */
function identified({ requirements, nonGoals, constraints, design }: IntentDraftReply) {
  return [...requirements, ...nonGoals, ...constraints, ...design.decisions];
}

/** The `must` requirements of a draft that nothing can show as met. */
function withoutScenario({ requirements }: IntentDraftReply): readonly Problem[] {
  return requirements
    .filter(({ priority, scenarios }) => priority === 'must' && scenarios.length === 0)
    .map(({ id }) => ({
      code: 'must-without-scenario',
      reason: `the requirement ${id} is a must and has no scenario`,
    }));
}

/** References to what is neither in `draft` nor in `basis`. Only the goal is referred to without an id. */
function unresolved(draft: IntentDraftReply, basis: readonly IntentBasis[]): readonly Problem[] {
  const idsOf = (entries: readonly { readonly id: string }[]) => entries.map(({ id }) => id);
  const known = {
    question: basis.map(({ question }): string => question),
    constraint: idsOf(draft.constraints),
    requirement: idsOf(draft.requirements),
    decision: idsOf(draft.design.decisions),
  };
  const resolves = ({ kind, id }: Trace) =>
    kind === 'goal' ? id === undefined : id !== undefined && known[kind].includes(id);
  return identified(draft).flatMap(({ id, traces }) =>
    traces
      .filter((trace) => !resolves(trace))
      .map((trace) => ({
        code: 'unresolved-reference' as const,
        reason: `${id} traces the ${trace.kind} ${trace.id ?? 'without an id'}, which is not there`,
      })),
  );
}

/** Questions of `basis` with an impact from `traceAt` that no requirement, non-goal or decision traces. */
function untraced(
  { requirements, nonGoals, design }: IntentDraftReply,
  basis: readonly IntentBasis[],
  traceAt: number,
): readonly Problem[] {
  const traced = [...requirements, ...nonGoals, ...design.decisions].flatMap(({ traces }) =>
    traces.flatMap(({ kind, id }) => (kind === 'question' ? [id] : [])),
  );
  return basis
    .filter(({ question, impact = 0 }) => impact >= traceAt && !traced.includes(question))
    .map(({ question, impact }) => ({
      code: 'untraced-question',
      reason: `no requirement, non-goal or decision traces ${question}, of impact ${String(impact)}`,
    }));
}

/** Ids that more than one thing has. */
function repeated(draft: IntentDraftReply): readonly Problem[] {
  const ids = identified(draft).map(({ id }) => id);
  const again = new Set(ids.filter((id, index) => ids.indexOf(id) !== index));
  return [...again].map((id) => ({ code: 'repeated-id', reason: `the id ${id} is repeated` }));
}

/** `reply` as a draft its document can keep, or everything wrong with it. */
export function judgeDraft(
  reply: IntentDraftReply,
  basis: readonly IntentBasis[],
  traceAt: number,
): { readonly draft: IntentDraft } | { readonly problems: readonly Problem[] } {
  const named = judgeRecordValues('intent', reply.record);
  const judged = judgeIntentDraft(reply);
  const problems: readonly Problem[] = [
    ...('problem' in judged ? [{ code: 'form' as const, reason: judged.problem }] : []),
    ...('problems' in named ? named.problems : []).map((reason) => ({
      code: 'record-value' as const,
      reason,
    })),
    ...withoutScenario(reply),
    ...unresolved(reply, basis),
    ...untraced(reply, basis, traceAt),
    ...repeated(reply),
  ];
  if (problems.length > 0 || 'problem' in judged || 'problems' in named) return { problems };
  return { draft: { ...judged.draft, record: named.record } };
}
