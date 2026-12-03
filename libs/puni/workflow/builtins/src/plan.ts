import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import { readDraftedSettings } from '@puni-monorepo/shared-drafting';
import { type Plan, planReplies, type PlanTarget, planTargets } from '@puni-monorepo/shared-plan';
import {
  type PlanSettings,
  planSettings,
  type ResolvedSettings,
} from '@puni-monorepo/shared-planning';
import type { Env } from '@puni-monorepo/shared-service';
import { type GraphWorkflow, puniChannels, runTask } from '@puni-monorepo/shared-workflow';
import { closing, kept, type PinCall } from './closing';
import {
  type Drafting,
  draftingChannels,
  type DraftingNext,
  type DraftingSdk,
  draftingTask,
  performDraft,
} from './drafting';
import {
  type DraftingStart,
  type HeldRecord,
  type InputSdk,
  pinDrafting,
} from './drafting-context';
import { renderPlan, renderPlanDraft } from './plan-body';
import draftStep from './plan-draft.md' with { type: 'text' };
import { performPoints } from './point-tasks';
import type { StampedCall } from './reply-round';

/** Where a reply of a plan leads. */
type PlanNext = DraftingNext<PlanTarget>;

/**
 * The part of the `puni.*` SDK `plan` calls, by the shape it relies on. The app binds the workflow
 * to the real SDK, so the compiler checks that SDK has this shape.
 */
export interface PlanSdk extends DraftingSdk, InputSdk {
  readonly navigator: DraftingSdk['navigator'] & {
    readonly planning: { readonly pin: { readonly plan: PinCall<PlanSettings> } };
    readonly plan: {
      readonly start: StampedCall<
        {
          readonly revision: number;
          readonly run: { readonly id: string; readonly startedAt: string };
          readonly intent: HeldRecord;
          readonly predecessors: readonly HeldRecord[];
          readonly settings: ResolvedSettings<PlanSettings>;
        },
        { readonly plan: Plan; readonly next: PlanNext }
      >;
      readonly advance: StampedCall<
        {
          readonly plan: unknown;
          readonly reply: unknown;
          readonly stamp: unknown;
          readonly at: unknown;
        },
        | { readonly kind: 'advanced'; readonly plan: Plan; readonly next: PlanNext }
        | {
            readonly kind: 'refused';
            readonly problems: readonly { readonly code: string; readonly reason: string }[];
          }
      >;
    };
  };
  readonly burokrat: DraftingSdk['burokrat'] & InputSdk['burokrat'];
}

const PlanState = Annotation.Root({ ...puniChannels, ...draftingChannels<Plan, PlanTarget>() });
type Shape = typeof PlanState.State;
type Update = Partial<Shape>;

/** Raised when a route, a judge or `navigator plan advance` changes what a run in flight would do. */
const revision = 1;

/** How a plan is drafted, tested, reviewed and filed. */
function draftingOf(puni: PlanSdk): Drafting<Plan, PlanTarget> {
  return {
    async advance({ drafted, ...given }, env) {
      const { output } = await puni.navigator.plan.advance({
        input: { ...given, plan: drafted },
        env,
      });
      return output.kind === 'refused'
        ? output
        : { kind: 'advanced', drafted: output.plan, next: output.next };
    },
    text: ({ document }) => renderPlanDraft(kept(document.plan, 'draft')),
    filed: ({ document }) => ({
      ...kept(document.plan, 'draft').record,
      body: renderPlan(document),
    }),
  };
}

/** Starts the plan of the intent, over the plans it replaces. */
async function start(
  puni: PlanSdk,
  { run, from, settings }: DraftingStart<PlanSettings>,
  env: Env,
) {
  const { claims, ...intent } = from;
  const { output, meta } = await puni.navigator.plan.start({
    input: { revision, run, intent, predecessors: claims, settings },
    env,
  });
  return {
    drafted: output.plan,
    next: output.next,
    predecessors: output.plan.document.replaces,
    startedAt: meta.finishedAt,
  };
}

/** How `review` is performed and what its owner is told. Only a person performs it. */
const performPlanReview = {
  performer: 'person',
  instructions:
    'Read the draft, its open questions and the points of its stress test, those that need you first. Give the digest shown, which names exactly this draft and these points. Accept, once no point is open and every change is in the draft; revise, with notes, decisions on points or both; reject; or abandon, with notes that say why. A decision chooses an option, gives another answer, dismisses the point or defers it, with a reason; it may overrule one already made. An accepted plan is in force; a rejected or abandoned one is filed and changes nothing.',
} as const;

/** How each node is performed, what it is told and where it may lead. */
const nodes = {
  draft: {
    ...performDraft(draftStep),
    schema: planReplies.draft,
    targets: planTargets.draft,
  },
  find: { ...performPoints.find, schema: planReplies.find, targets: planTargets.find },
  merge: { ...performPoints.merge, schema: planReplies.merge, targets: planTargets.merge },
  score: { ...performPoints.score, schema: planReplies.score, targets: planTargets.score },
  verify: { ...performPoints.verify, schema: planReplies.verify, targets: planTargets.verify },
  review: { ...performPlanReview, schema: planReplies.review, targets: planTargets.review },
} as const;

/**
 * `plan`: drafts the work that delivers an accepted intent, stress-tests the first draft unless its
 * settings say not to, has its owner review the draft with its points, and files it as a plan record
 * that supersedes the plans its intent claims. Settings in a committed file can waive the review.
 * `navigator plan advance` decides every route. `closing` files the record.
 */
export const plan: GraphWorkflow<PlanSdk> = {
  name: 'plan',
  description:
    'Plan the work of an accepted intent, stress-tested, for its owner to accept, and file it. For a small change without an intent, use quick-plan.',
  revision,
  inputs: {
    intent: { description: 'The records-repository path of the intent it delivers.' },
    settings: {
      description:
        'default (when left out), quick, or a committed settings file, puni-planning/plan/<name>.json.',
      optional: true,
    },
    set: {
      description: 'A JSON object of settings merged on top, such as {"stress":{"enabled":false}}.',
      optional: true,
    },
  },
  build: (puni) => {
    const drafting = draftingOf(puni);
    const task = (node: keyof typeof nodes) =>
      draftingTask<Plan, PlanTarget, Shape>(puni, drafting, node, nodes[node]);
    const end = closing<Shape>(puni, {
      end: END,
      retries: ({ drafted }) => {
        const { settings } = kept(drafted, 'document').document;
        const read = readDraftedSettings(planSettings, settings);
        if ('problem' in read) throw new Error(`the settings of the run: ${read.problem}`);
        return read.settings.values.publish.retries;
      },
    });
    return new StateGraph(PlanState)
      .addNode(
        ...runTask<Shape, Update>('context', {
          run: (state, env) =>
            pinDrafting(
              puni,
              {
                pin: puni.navigator.planning.pin.plan,
                from: 'intent',
                start: (given, callEnv) => start(puni, given, callEnv),
              },
              state,
              env,
            ),
        }),
      )
      .addNode(...task('draft'))
      .addNode(...task('find'))
      .addNode(...task('merge'))
      .addNode(...task('score'))
      .addNode(...task('verify'))
      .addNode(...task('review'))
      .addNode(...end.file)
      .addNode(...end.check)
      .addNode(...end.publish)
      .addEdge(START, 'context')
      .addEdge('context', 'draft')
      .addEdge('file', 'check')
      .addEdge('check', 'publish')
      .addConditionalEdges('publish', end.routePublished, end.publishTargets);
  },
};
