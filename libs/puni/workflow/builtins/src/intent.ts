import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import { readDraftedSettings } from '@puni-monorepo/shared-drafting';
import {
  type Intent,
  intentReplies,
  type IntentTarget,
  intentTargets,
} from '@puni-monorepo/shared-intent';
import {
  type IntentSettings,
  intentSettings,
  type ResolvedSettings,
} from '@puni-monorepo/shared-planning';
import type { RecordRef } from '@puni-monorepo/shared-records';
import type { Env } from '@puni-monorepo/shared-service';
import { type GraphWorkflow, puniChannels, runTask } from '@puni-monorepo/shared-workflow';
import { closing, type FiledIn, kept, type PinCall } from './closing';
import {
  type Drafting,
  draftingChannels,
  type DraftingNext,
  type DraftingSdk,
  draftingTask,
  performDraft,
  performReview,
} from './drafting';
import {
  type DraftingStart,
  type InputRecord,
  type InputSdk,
  pinDrafting,
} from './drafting-context';
import { renderIntent, renderIntentDraft } from './intent-body';
import draftStep from './intent-draft.md' with { type: 'text' };
import type { StampedCall } from './reply-round';
import { type CurrentSdk, findSuperseded } from './superseded';

/** Where a reply of an intent leads. */
type IntentNext = DraftingNext<IntentTarget>;

/**
 * The part of the `puni.*` SDK `intent` calls, by the shape it relies on. The app binds the workflow
 * to the real SDK, so the compiler checks that SDK has this shape.
 */
export interface IntentSdk extends DraftingSdk, CurrentSdk, InputSdk {
  readonly navigator: DraftingSdk['navigator'] & {
    readonly planning: { readonly pin: { readonly intent: PinCall<IntentSettings> } };
    readonly intent: {
      readonly start: StampedCall<
        {
          readonly revision: number;
          readonly run: { readonly id: string; readonly startedAt: string };
          readonly inspection: InputRecord;
          readonly group?: string | undefined;
          readonly settings: ResolvedSettings<IntentSettings>;
        },
        { readonly intent: Intent; readonly next: IntentNext }
      >;
      readonly advance: StampedCall<
        {
          readonly intent: unknown;
          readonly reply: unknown;
          readonly stamp: unknown;
          readonly at: unknown;
        },
        | { readonly kind: 'advanced'; readonly intent: Intent; readonly next: IntentNext }
        | {
            readonly kind: 'refused';
            readonly problems: readonly { readonly code: string; readonly reason: string }[];
          }
      >;
    };
  };
  readonly burokrat: DraftingSdk['burokrat'] &
    CurrentSdk['burokrat'] &
    InputSdk['burokrat'] & {
      readonly record: {
        readonly claims: StampedCall<
          {
            readonly repository: FiledIn;
            readonly run: string;
            readonly claims: readonly RecordRef[];
            readonly predecessors: readonly RecordRef[];
          },
          { readonly conflicts: readonly string[] }
        >;
      };
    };
}

const IntentState = Annotation.Root({
  ...puniChannels,
  ...draftingChannels<Intent, IntentTarget>(),
});
type Shape = typeof IntentState.State;
type Update = Partial<Shape>;

/** Raised when a route, a judge or `navigator intent advance` changes what a run in flight would do. */
const revision = 1;

/** How an intent is drafted, reviewed and filed. */
function draftingOf(puni: IntentSdk): Drafting<Intent, IntentTarget> {
  return {
    async advance({ drafted, ...given }, env) {
      const { output } = await puni.navigator.intent.advance({
        input: { ...given, intent: drafted },
        env,
      });
      return output.kind === 'refused'
        ? output
        : { kind: 'advanced', drafted: output.intent, next: output.next };
    },
    text: ({ document }) => renderIntentDraft(kept(document.intent, 'draft')),
    filed: ({ document }) => ({
      ...kept(document.intent, 'draft').record,
      body: renderIntent(document),
    }),
  };
}

/** Starts the intent of the inspection, on plans no other current intent claims. */
async function start(
  puni: IntentSdk,
  { puniInputs }: Shape,
  { run, from, settings, place }: DraftingStart<IntentSettings>,
  env: Env,
) {
  const intents = { ...place, kind: 'intent' } as const;
  const predecessors = await findSuperseded(puni, puniInputs['supersedes'], intents, env);
  const { output, meta } = await puni.navigator.intent.start({
    input: { revision, run, inspection: from, group: puniInputs['group'], settings },
    env,
  });
  const claims = output.intent.document.replaces;
  const { output: claimed } = await puni.burokrat.record.claims({
    input: { ...place, claims, predecessors },
    env,
  });
  if (claimed.conflicts.length > 0) throw new Error(claimed.conflicts.join('; '));
  return {
    drafted: output.intent,
    next: output.next,
    predecessors,
    startedAt: meta.finishedAt,
  };
}

/**
 * `intent`: drafts what is to change and how from a concluded inspection, has its owner review the
 * draft, and files it as an intent record, whatever they make of it. Settings in a committed file can
 * waive the review. `navigator intent advance` decides every route. `closing` files the record.
 */
export const intent: GraphWorkflow<IntentSdk> = {
  name: 'intent',
  description:
    'Draft the change a concluded inspection led to, for its owner to accept, and file it.',
  revision,
  inputs: {
    inspection: { description: 'The records-repository path of the inspection it is made from.' },
    group: {
      description:
        'The id of the group of plans it replaces, such as G1; required when the inspection groups plans.',
      optional: true,
    },
    settings: {
      description:
        'default (when left out), quick, or a committed settings file, puni-planning/intent/<name>.json.',
      optional: true,
    },
    set: { description: 'A JSON object of settings merged on top.', optional: true },
    supersedes: {
      description:
        'The records-repository paths of the filed intents this one replaces, comma-separated.',
      optional: true,
    },
  },
  build: (puni) => {
    const drafting = draftingOf(puni);
    const end = closing<Shape>(puni, {
      end: END,
      retries: ({ drafted }) => {
        const { settings } = kept(drafted, 'document').document;
        const read = readDraftedSettings(intentSettings, settings);
        if ('problem' in read) throw new Error(`the settings of the run: ${read.problem}`);
        return read.settings.values.publish.retries;
      },
    });
    return new StateGraph(IntentState)
      .addNode(
        ...runTask<Shape, Update>('context', {
          run: (state, env) =>
            pinDrafting(
              puni,
              {
                pin: puni.navigator.planning.pin.intent,
                from: 'inspection',
                start: (given, callEnv) => start(puni, state, given, callEnv),
              },
              state,
              env,
            ),
        }),
      )
      .addNode(
        ...draftingTask<Intent, IntentTarget, Shape>(puni, drafting, 'draft', {
          ...performDraft(draftStep),
          schema: intentReplies.draft,
          targets: intentTargets.draft,
        }),
      )
      .addNode(
        ...draftingTask<Intent, IntentTarget, Shape>(puni, drafting, 'review', {
          ...performReview,
          schema: intentReplies.review,
          targets: intentTargets.review,
        }),
      )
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
