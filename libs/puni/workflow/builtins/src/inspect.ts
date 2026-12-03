import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import {
  type Inspection,
  type InspectionNode,
  inspectionReplies,
  type InspectionStart,
  type InspectionTarget,
  inspectionTargets,
  settingsOfInspection,
} from '@puni-monorepo/shared-inspection';
import type { InspectSettings } from '@puni-monorepo/shared-planning';
import { leakIn } from '@puni-monorepo/shared-points';
import type { Env } from '@puni-monorepo/shared-service';
import {
  agentTask,
  type AgentTaskPerforming,
  type GraphTask,
  type GraphWorkflow,
  puniChannels,
  type PuniState,
  type ReplyVerdict,
  type RoundStamp,
  runTask,
} from '@puni-monorepo/shared-workflow';
import {
  closing,
  closingChannels,
  type ClosingSdk,
  filedIn,
  kept,
  latest,
  type PinCall,
  type RunFiling,
  type RunLook,
  type RunRepositories,
} from './closing';
import { type AnswersSdk, closeAnswers, pinAnswers, resumeClosing } from './inspect-answers';
import askStep from './inspect-ask.md' with { type: 'text' };
import assessStep from './inspect-assess.md' with { type: 'text' };
import concludeStep from './inspect-conclude.md' with { type: 'text' };
import reassessStep from './inspect-reassess.md' with { type: 'text' };
import { citedBy, uncitable } from './inspect-sources';
import { renderInspection } from './inspection-body';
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
import { currentRecords, type CurrentSdk, findSuperseded } from './superseded';

/** Where a reply leads, and what that node is shown. */
interface InspectionNext {
  readonly node: InspectionTarget;
  readonly input: Readonly<Record<string, unknown>>;
}

/** What a reply makes of an inspection, or what is wrong with it. */
type Advanced =
  | { readonly kind: 'advanced'; readonly inspection: Inspection; readonly next: InspectionNext }
  | { readonly kind: 'refused'; readonly problems: readonly string[] };

/**
 * The part of the `puni.*` SDK `inspect` calls, by the shape it relies on. The app binds the
 * workflow to the real SDK, so the compiler checks that SDK has this shape.
 */
export interface InspectSdk extends ClosingSdk, CurrentSdk {
  readonly burokrat: ClosingSdk['burokrat'] & CurrentSdk['burokrat'];
  readonly navigator: {
    readonly planning: {
      readonly pin: { readonly inspect: PinCall<InspectSettings> };
      readonly look: StampedCall<
        {
          readonly repositories: RunRepositories;
          readonly commit: string;
          readonly branches?: boolean;
          readonly sources?: readonly {
            readonly kind: 'file' | 'record' | 'command' | 'url';
            readonly at: string;
          }[];
        },
        RunLook
      >;
    };
    readonly inspection: AnswersSdk & {
      readonly start: StampedCall<
        InspectionStart,
        { readonly inspection: Inspection; readonly next: InspectionNext }
      >;
      readonly advance: StampedCall<
        {
          readonly inspection: unknown;
          readonly reply: unknown;
          readonly stamp: unknown;
          readonly at: unknown;
        },
        Advanced
      >;
    };
  };
}

/** `inspect`'s state: puni's channels, the inspection, where its last reply led, when its current node was reached, and what it files. */
const InspectState = Annotation.Root({
  ...puniChannels,
  ...closingChannels,
  inspection: latest<Inspection>(),
  next: latest<InspectionNext>(),
  reachedAt: latest<string>(),
});
type Shape = typeof InspectState.State;
type Update = Partial<Shape>;

/** Raised when a route, a judge or `navigator inspection advance` changes what a run in flight would do. */
const revision = 3;

/** How each node is performed and what it is told. Only a person performs `interview`. */
const performing: Readonly<
  Record<InspectionNode, AgentTaskPerforming & { readonly instructions: string }>
> = {
  ask: { profileHint: 'propose', instructions: stepText(askStep) },
  assess: { profileHint: 'score', instructions: stepText(assessStep) },
  interview: {
    performer: 'person',
    instructions:
      'Read the direction, the notices and the questions, in the order given. Answer a question with one of its options or in your own words, from the ticket and at the version shown; or defer it. You may stop after any answer. Finish with proceed, reject or abandon and why: that is the only way the inspection ends.',
  },
  reassess: { profileHint: 'propose', instructions: stepText(reassessStep) },
  conclude: { profileHint: 'propose', instructions: stepText(concludeStep) },
};

/** What `inspection` is filed as, frozen on the day of `at`. */
function freeze({ document, work }: Inspection, at: string): RunFiling {
  const values = kept(work.record, 'record values');
  return {
    ...values,
    date: at.slice(0, 10),
    at,
    commit: document.commit.slice(0, 40),
    body: renderInspection(values.title, document),
    document,
    predecessors: document.supersedes,
  };
}

/** What an accepted reply makes of the run. */
interface Taken {
  readonly inspection: Inspection;
  readonly next: InspectionNext;
  readonly reachedAt: string;
  readonly filing?: RunFiling;
}

/**
 * The verdict of what `advanced` at `at`. Where the run ends, what it keeps and would file must be
 * something a record may hold.
 */
function takenAs(
  advanced: Advanced,
  at: string,
  roots: readonly string[],
): Exclude<ReplyVerdict<Taken>, { kind: 'again' }> {
  if (advanced.kind === 'refused') return refused('inspection', advanced.problems.join('; '));
  const { inspection, next } = advanced;
  if (next.node !== 'file')
    return { kind: 'accepted', update: { inspection, next, reachedAt: at } };
  const update = withholdPaths({ inspection, next, reachedAt: at }, roots);
  const filing = freeze(update.inspection, at);
  return judgeFiling(update, filing, filing, roots);
}

/**
 * Judges a reply of `node`: what must be read first, that it holds nothing a record may not, then
 * `navigator inspection advance`, which decides the rest and where it leads.
 *
 * A finish that counts closes the answers file before the run keeps it, so no crash can leave the
 * file open after a finish was taken. What the owner said between this reply and the closing is in
 * the file then, and is taken with it, but for what no record may hold, of which they are told.
 * Anything said later is refused to them.
 */
async function judge(
  puni: InspectSdk,
  node: InspectionNode,
  reply: unknown,
  { repositories: pinned, inspection, reachedAt }: Shape,
  env: Env,
  made: RoundStamp,
): Promise<ReplyVerdict<Update>> {
  const repositories = kept(pinned, 'repositories');
  const looked = await puni.navigator.planning.look({
    input: {
      repositories,
      commit: kept(inspection, 'inspection').document.commit,
      sources: node === 'ask' ? citedBy(reply) : [],
    },
    env,
  });
  const { output: look, meta } = looked;
  const { document } = kept(inspection, 'inspection');
  const roots = hostRoots(repositories, env);
  const shown = document.tickets.at(-1)?.number;
  // A run may have got a directory of its own since it last asked.
  if (node === 'interview') await pinAnswers(puni.navigator.inspection, shown, roots, env);
  const leak = leakIn({ reply }, roots);
  if (leak !== undefined) {
    const problem = `${leak.problem}; where the reply is of the answers file, give any answer again and submit the reply that prints`;
    return refuseLeak(node === 'interview' ? { ...leak, problem } : leak);
  }
  if (look.missing.length > 0) {
    return refused(
      'source',
      `there is no such file: ${look.missing.join(', ')}; cite a file by its path in its repository, at the commit inspected`,
    );
  }
  const unnamed = node === 'ask' ? uncitable(document, citedBy(reply)) : [];
  if (unnamed.length > 0) {
    return refused(
      'source',
      `these records are not for this inspection to cite: ${unnamed.join(', ')}; cite those the goal names by path, those this inspection replaces, and the plans it is given`,
    );
  }
  const given =
    node === 'interview' && inspectionReplies.interview.allows(reply)
      ? await resumeClosing(puni.navigator.inspection, reply, shown, roots, env)
      : undefined;
  const at = meta.finishedAt;
  const advance = (text: unknown) =>
    puni.navigator.inspection.advance({
      input: {
        inspection,
        reply: text,
        at,
        stamp: stampOf(node, reachedAt, looked, env, made, roots),
      },
      env,
    });
  let taken = takenAs((await advance(given ?? reply)).output, at, roots);
  if (taken.kind === 'refused') return taken;
  const ticket = taken.update.inspection.document.decision?.ticket;
  if (given !== undefined && ticket !== undefined) {
    const whole = await closeAnswers(puni.navigator.inspection, given, ticket, roots, env);
    taken = takenAs((await advance(whole)).output, at, roots);
  }
  if (taken.kind === 'accepted' && taken.update.next.node === 'interview') {
    const { tickets } = taken.update.inspection.document;
    await pinAnswers(puni.navigator.inspection, tickets.at(-1)?.number, roots, env);
  }
  return taken;
}

/** The task of `node`, which shows what the last reply led to and goes where the next one leads. */
function replyTask(
  puni: InspectSdk,
  node: InspectionNode,
): GraphTask<Shape, Update | Partial<PuniState>> {
  return agentTask<Shape, Update>(node, {
    ...performing[node],
    input: ({ next }) => next?.input,
    reply: {
      schema: inspectionReplies[node],
      judge: (reply, state, env, made) => judge(puni, node, reply, state, env, made),
    },
    then: {
      targets: inspectionTargets[node],
      route: ({ next }) => kept(next, 'next node').node,
    },
  });
}

/** Pins what the run works for, loads the records it needs and makes the inspection. */
async function pinContext(puni: InspectSdk, { puniInputs }: Shape, env: Env): Promise<Update> {
  const run = kept(env.run, 'run in its env');
  const { output: pinned } = await puni.navigator.planning.pin.inspect({
    input: { settings: puniInputs['settings'], set: puniInputs['set'] },
    env,
  });
  const { commit, tree, repositories, settings } = pinned;
  const place = { repository: filedIn(repositories), run: run.runId };
  const inspections = { ...place, kind: 'inspection' } as const;
  const supersedes = await findSuperseded(puni, puniInputs['supersedes'], inspections, env);
  const reconciles = settings.values.reconcile
    ? await currentRecords(puni, { ...place, kind: 'plan' }, env)
    : [];
  const start: InspectionStart = {
    revision,
    run: { id: run.runId, startedAt: run.startedAt },
    goal: puniInputs['goal'] ?? '',
    commit,
    tree,
    settings,
    supersedes,
    reconciles,
  };
  const leak = leakIn(start, hostRoots(repositories, env));
  if (leak !== undefined) throw new Error(`the inputs cannot be kept: ${leak.problem}`);
  const { output: started, meta } = await puni.navigator.inspection.start({ input: start, env });
  return {
    repositories,
    inspection: started.inspection,
    next: started.next,
    reachedAt: meta.finishedAt,
  };
}

/**
 * `inspect`: asks what must be known before a goal is worked on, and files the answers as an
 * inspection record. Rounds of `ask` and `assess` go on until the direction is confident enough; then
 * the owner is interviewed, each of their answers reassessed, and `conclude` writes the closing text.
 * `navigator inspection advance` decides every route. `closing` files the record.
 */
export const inspect: GraphWorkflow<InspectSdk> = {
  name: 'inspect',
  description: 'Inspect a goal in ranked questions with its owner, and file what was found.',
  revision,
  inputs: {
    goal: { description: 'What is inspected, with the artifacts it names.' },
    settings: {
      description:
        'default (when left out), quick, or a committed settings file, puni-planning/inspect/<name>.json.',
      optional: true,
    },
    set: { description: 'A JSON object of settings merged on top.', optional: true },
    supersedes: {
      description:
        'The records-repository paths of the filed inspections this one replaces, comma-separated.',
      optional: true,
    },
  },
  build: (puni) => {
    const end = closing<Shape>(puni, {
      end: END,
      retries: ({ inspection }) => {
        const { document } = kept(inspection, 'inspection');
        return kept(settingsOfInspection(document), 'settings of inspect').publish.retries;
      },
    });
    return new StateGraph(InspectState)
      .addNode(
        ...runTask<Shape, Update>('context', { run: (state, env) => pinContext(puni, state, env) }),
      )
      .addNode(...replyTask(puni, 'ask'))
      .addNode(...replyTask(puni, 'assess'))
      .addNode(...replyTask(puni, 'interview'))
      .addNode(...replyTask(puni, 'reassess'))
      .addNode(...replyTask(puni, 'conclude'))
      .addNode(...end.file)
      .addNode(...end.check)
      .addNode(...end.publish)
      .addEdge(START, 'context')
      .addEdge('context', 'ask')
      .addEdge('file', 'check')
      .addEdge('check', 'publish')
      .addConditionalEdges('publish', end.routePublished, end.publishTargets);
  },
};
