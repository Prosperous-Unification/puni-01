import type { DraftProblem } from '@puni-monorepo/shared-drafting';
import { leakIn } from '@puni-monorepo/shared-points';
import {
  type IntentDocument,
  maskPlanNumbers,
  type PlanDocument,
  type RecordRef,
  withoutPlanNumbers,
} from '@puni-monorepo/shared-records';
import type { Env } from '@puni-monorepo/shared-service';
import {
  agentTask,
  type AgentTaskPerforming,
  type GraphTask,
  type PuniState,
  type ReplySchema,
  type ReplyVerdict,
  type RoundStamp,
} from '@puni-monorepo/shared-workflow';
import {
  closingChannels,
  type ClosingSdk,
  type ClosingState,
  kept,
  latest,
  type RunFiling,
  type RunLook,
  type RunRepositories,
} from './closing';
import type { RecordValues } from './record-task';
import {
  hostRoots,
  judgeFiling,
  refused,
  refuseLeak,
  type StampedCall,
  stampOf,
  withholdPaths,
} from './reply-round';
import { stepText } from './step-text';

/** A document while it is drafted, as its `advance` keeps it. */
export interface Drafted {
  readonly document: IntentDocument | PlanDocument;
}

/** Where a reply leads, and what that node is shown. */
export interface DraftingNext<Node extends string> {
  readonly node: Node;
  readonly input: Readonly<Record<string, unknown>>;
}

/** The channels of a workflow that drafts a document: those of `closing`, the commit it is pinned to, the records its own would supersede, the document, where its last reply led and when its current node was reached. */
export function draftingChannels<Kept extends Drafted, Node extends string>() {
  return {
    ...closingChannels,
    commit: latest<string>(),
    predecessors: latest<readonly RecordRef[]>(),
    drafted: latest<Kept>(),
    next: latest<DraftingNext<Node>>(),
    reachedAt: latest<string>(),
  };
}

/** The part of a state {@link draftingChannels} gives. */
export interface DraftingState<Kept extends Drafted, Node extends string> extends ClosingState {
  readonly commit?: string | undefined;
  readonly predecessors?: readonly RecordRef[] | undefined;
  readonly drafted?: Kept | undefined;
  readonly next?: DraftingNext<Node> | undefined;
  readonly reachedAt?: string | undefined;
}

/** What a reply makes of a {@link DraftingState}. */
export interface DraftingUpdate<Kept extends Drafted, Node extends string> {
  readonly drafted: Kept;
  readonly next: DraftingNext<Node>;
  readonly reachedAt: string;
  readonly filing?: RunFiling;
}

/** The part of the `puni.*` SDK that judging a reply calls. */
export interface DraftingSdk extends ClosingSdk {
  readonly navigator: {
    readonly planning: {
      readonly look: StampedCall<
        { readonly repositories: RunRepositories; readonly commit: string },
        RunLook
      >;
    };
  };
}

/** What differs between the documents that are drafted. */
export interface Drafting<Kept extends Drafted, Node extends string> {
  /** Takes one reply, as `navigator <kind> advance` does. */
  readonly advance: (
    given: {
      readonly drafted: Kept;
      readonly reply: unknown;
      readonly stamp: object;
      readonly at: string;
    },
    env: Env,
  ) => Promise<
    | { readonly kind: 'advanced'; readonly drafted: Kept; readonly next: DraftingNext<Node> }
    | { readonly kind: 'refused'; readonly problems: readonly DraftProblem[] }
  >;
  /** The draft as text, for its owner to read. */
  readonly text: (drafted: Kept) => string;
  /** What the document is filed under, and the body of its record. */
  readonly filed: (drafted: Kept) => RecordValues & { readonly body: string };
}

/** How `draft` is performed and what it is told: its `step` prompt. */
export function performDraft(step: string) {
  return { profileHint: 'propose', instructions: stepText(step) } as const;
}

/** How `review` is performed and what its owner is told. Only a person performs it. */
export const performReview = {
  performer: 'person',
  instructions:
    'Read the draft, then say what becomes of it: accept; revise, with notes that say what to change; reject; or abandon, with notes that say why. Give the digest shown, which names exactly this draft. An accepted draft is in force; a rejected or abandoned one is filed and changes nothing.',
} as const;

/** What the draft of `state` is filed as, frozen on the day of `at`. */
function freeze<Kept extends Drafted, Node extends string>(
  drafting: Drafting<Kept, Node>,
  drafted: Kept,
  { commit, predecessors }: DraftingState<Kept, Node>,
  at: string,
): RunFiling {
  return {
    ...drafting.filed(drafted),
    date: at.slice(0, 10),
    at,
    commit: kept(commit, 'commit').slice(0, 40),
    document: drafted.document,
    predecessors: kept(predecessors, 'predecessors'),
  };
}

/** `filing` without the numbers of its work items where it lists them, which are no addresses. */
function checkable(filing: RunFiling): object {
  const { document, body } = filing;
  return {
    ...filing,
    document: withoutPlanNumbers(document),
    body:
      document.schema === 'puni.plan/1'
        ? maskPlanNumbers(body.split('\n'), document).join('\n')
        : body,
  };
}

/**
 * Judges a reply of `node`: the run must stand where it is pinned, and the reply hold nothing a
 * record may not; then `advance` decides the rest and where it leads. A refusal has the codes of its
 * problems, which the next stamp keeps.
 */
async function judge<Kept extends Drafted, Node extends string>(
  puni: DraftingSdk,
  drafting: Drafting<Kept, Node>,
  node: Node,
  reply: unknown,
  state: DraftingState<Kept, Node>,
  env: Env,
  made: RoundStamp,
): Promise<ReplyVerdict<DraftingUpdate<Kept, Node>>> {
  const repositories = kept(state.repositories, 'repositories');
  const looked = await puni.navigator.planning.look({
    input: { repositories, commit: kept(state.commit, 'commit') },
    env,
  });
  const roots = hostRoots(repositories, env);
  const leak = leakIn({ reply: withoutPlanNumbers(reply) }, roots);
  if (leak !== undefined) return refuseLeak(leak);
  const at = looked.meta.finishedAt;
  const advanced = await drafting.advance(
    {
      drafted: kept(state.drafted, 'document'),
      reply,
      at,
      stamp: stampOf(node, state.reachedAt, looked, env, made, roots),
    },
    env,
  );
  if (advanced.kind === 'refused') {
    const codes = new Set(advanced.problems.map(({ code }) => code));
    const reasons = advanced.problems.map(({ code, reason }) => `${code}: ${reason}`);
    return refused([...codes].join(' '), reasons.join('; '));
  }
  const { drafted, next } = advanced;
  const reached = { drafted, next, reachedAt: at };
  if (next.node !== 'file') return { kind: 'accepted', update: reached };
  const isAccepted = drafted.document.outcome === 'accepted';
  const update = isAccepted ? reached : withholdPaths(reached, roots);
  const filing = freeze(drafting, update.drafted, state, at);
  return judgeFiling(update, filing, checkable(filing), roots);
}

/**
 * The task of `node`, which shows what the last reply led to and goes where the next one leads. A
 * `review` shows the draft as text.
 */
export function draftingTask<
  Kept extends Drafted,
  Node extends string,
  State extends DraftingState<Kept, Node>,
>(
  puni: DraftingSdk,
  drafting: Drafting<Kept, Node>,
  node: Node,
  spec: AgentTaskPerforming & {
    readonly instructions: string;
    readonly schema: ReplySchema;
    readonly targets: readonly Node[];
  },
): GraphTask<State, DraftingUpdate<Kept, Node> | Partial<PuniState>> {
  const { schema, targets, ...performing } = spec;
  return agentTask<State, DraftingUpdate<Kept, Node>>(node, {
    ...performing,
    input: ({ next, drafted }) =>
      node === 'review' && drafted !== undefined
        ? { ...next?.input, draft: drafting.text(drafted) }
        : next?.input,
    reply: {
      schema,
      judge: (reply, state, env, made) => judge(puni, drafting, node, reply, state, env, made),
    },
    then: { targets, route: ({ next }) => next.node },
  });
}
