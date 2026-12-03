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
import type { InspectSettings, ResolvedSettings } from '@puni-monorepo/shared-planning';
import { type Leak, leakIn } from '@puni-monorepo/shared-points';
import type { RecordRef } from '@puni-monorepo/shared-records';
import type { Env, ServiceCall } from '@puni-monorepo/shared-service';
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
  kept,
  type RunFiling,
  type RunLook,
  type RunRepositories,
} from './closing';
import { type AnswersSdk, closeAnswers, resumeClosing } from './inspect-answers';
import askStep from './inspect-ask.md' with { type: 'text' };
import assessStep from './inspect-assess.md' with { type: 'text' };
import concludeStep from './inspect-conclude.md' with { type: 'text' };
import reassessStep from './inspect-reassess.md' with { type: 'text' };
import { renderInspection } from './inspection-body';
import { stepText } from './step-text';

/** One SDK call as a workflow sees it: its bag in, its output out, and when and by which puni it was made. */
type Call<Input, Output> = (call: ServiceCall<Input>) => Promise<{
  readonly output: Output;
  readonly meta: { readonly finishedAt: string; readonly puniVersion: string };
}>;

/** Where a reply leads, and what that node is shown. */
interface InspectionNext {
  readonly node: InspectionTarget;
  readonly input: Readonly<Record<string, unknown>>;
}

/**
 * The part of the `puni.*` SDK `inspect` calls, by the shape it relies on. The app binds the
 * workflow to the real SDK, so the compiler checks that SDK has this shape.
 */
export interface InspectSdk extends ClosingSdk {
  readonly navigator: {
    readonly planning: {
      readonly pin: Call<
        {
          readonly workflow: 'inspect';
          readonly settings?: string | undefined;
          readonly set?: string | undefined;
        },
        {
          readonly commit: string;
          readonly tree: string;
          readonly repositories: RunRepositories;
          readonly settings: ResolvedSettings<InspectSettings>;
        }
      >;
      readonly look: Call<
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
      readonly start: Call<
        InspectionStart,
        { readonly inspection: Inspection; readonly next: InspectionNext }
      >;
      readonly advance: Call<
        {
          readonly inspection: unknown;
          readonly reply: unknown;
          readonly stamp: unknown;
          readonly at: unknown;
        },
        | {
            readonly kind: 'advanced';
            readonly inspection: Inspection;
            readonly next: InspectionNext;
          }
        | { readonly kind: 'refused'; readonly problems: readonly string[] }
      >;
    };
  };
  readonly burokrat: {
    readonly record: ClosingSdk['burokrat']['record'] & {
      readonly current: Call<
        {
          readonly repository: {
            readonly root: string;
            readonly remote: string;
            readonly branch: string;
          };
          readonly run: string;
          readonly kind: 'inspection' | 'plan';
        },
        readonly { readonly ref: RecordRef }[]
      >;
    };
  };
}

const latest = <Value>() =>
  Annotation<Value | undefined>({ reducer: (_, next) => next, default: () => undefined });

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
const revision = 1;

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

/** The paths of this host a run's documents may not name. */
function hostRoots(repositories: RunRepositories, env: Env): readonly string[] {
  return [env.workspace.root, repositories.state.root, repositories.records.root];
}

/** What `inspection` is filed as, frozen on the day of `at`. */
function freeze({ document, work }: Inspection, at: string): RunFiling {
  const values = kept(work.record, 'record values');
  return {
    ...values,
    date: at.slice(0, 10),
    commit: document.commit.slice(0, 40),
    body: renderInspection(values.title, document),
    document,
    predecessors: document.supersedes,
  };
}

/** The files and records the facts of an `ask` cite. */
function citedBy(reply: unknown): (typeof inspectionReplies.ask.infer)['facts'][number]['sources'] {
  return inspectionReplies.ask.allows(reply) ? reply.facts.flatMap(({ sources }) => sources) : [];
}

const refused = (code: string, reason: string): ReplyVerdict<Update> => ({
  kind: 'refused',
  code,
  reason,
});

/**
 * Judges a reply of `node`: what must be read first, that it holds nothing a record may not, then
 * `navigator inspection advance`, which decides the rest and where it leads.
 *
 * A finish that counts closes the answers file before the run keeps it, so no crash can leave the
 * file open after a finish was taken. What the owner said between this reply and the closing is in
 * the file then, and is taken with it; anything said later is refused to them.
 */
async function judge(
  puni: InspectSdk,
  node: InspectionNode,
  reply: unknown,
  { repositories: pinned, inspection, reachedAt }: Shape,
  env: Env,
  { made, refusals }: RoundStamp,
): Promise<ReplyVerdict<Update>> {
  const repositories = kept(pinned, 'repositories');
  const { output: look, meta } = await puni.navigator.planning.look({
    input: {
      repositories,
      commit: kept(inspection, 'inspection').document.commit,
      sources: node === 'ask' ? citedBy(reply) : [],
    },
    env,
  });
  const leakOf = (text: unknown) => leakIn({ text }, hostRoots(repositories, env));
  const refuseLeak = ({ code, problem }: Leak) =>
    refused(code, `the reply cannot be kept: ${problem}`);
  const leak = leakOf(reply);
  if (leak !== undefined) return refuseLeak(leak);
  if (look.missing.length > 0) {
    return refused(
      'source',
      `there is no such file: ${look.missing.join(', ')}; cite a file by its path in its repository, at the commit inspected`,
    );
  }
  const shown = kept(inspection, 'inspection').document.tickets.at(-1)?.number;
  const given =
    node === 'interview' && inspectionReplies.interview.allows(reply)
      ? await resumeClosing(puni.navigator.inspection, reply, shown, env)
      : undefined;
  const left = leakOf(given);
  if (left !== undefined) return refuseLeak(left);
  const at = meta.finishedAt;
  const advance = (text: unknown) =>
    puni.navigator.inspection.advance({
      input: {
        inspection,
        reply: text,
        at,
        stamp: {
          node,
          startedAt: reachedAt ?? at,
          endedAt: at,
          actor: env.actor,
          host: env.host.id,
          puni: meta.puniVersion,
          head: look.head,
          tree: look.tree,
          made,
          refusals,
        },
      },
      env,
    });
  let { output: advanced } = await advance(given ?? reply);
  if (advanced.kind === 'refused') return refused('inspection', advanced.problems.join('; '));
  const ticket = advanced.inspection.document.decision?.ticket;
  if (given !== undefined && ticket !== undefined) {
    const whole = await closeAnswers(puni.navigator.inspection, given, ticket, env);
    const late = leakOf(whole);
    if (late !== undefined) return refuseLeak(late);
    ({ output: advanced } = await advance(whole));
    if (advanced.kind === 'refused') return refused('inspection', advanced.problems.join('; '));
  }
  return {
    kind: 'accepted',
    update: {
      inspection: advanced.inspection,
      next: advanced.next,
      reachedAt: at,
      ...(advanced.next.node === 'file' ? { filing: freeze(advanced.inspection, at) } : {}),
    },
  };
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

/** The records of `paths` among the current inspections of the run's records repository. */
function findSuperseded(
  paths: readonly string[],
  current: readonly { readonly ref: RecordRef }[],
): readonly RecordRef[] {
  if (new Set(paths).size !== paths.length) throw new Error('the input supersedes repeats a path');
  return paths.map((path) => {
    const found = current.find(({ ref }) => ref.path === path);
    if (found === undefined) {
      throw new Error(`the input supersedes names ${path}, which is no current inspection`);
    }
    return found.ref;
  });
}

/** Pins what the run works for, loads the records it needs and makes the inspection. */
async function pinContext(puni: InspectSdk, { puniInputs }: Shape, env: Env): Promise<Update> {
  const run = kept(env.run, 'run in its env');
  const { output: pinned } = await puni.navigator.planning.pin({
    input: {
      workflow: 'inspect',
      settings: puniInputs['settings'],
      set: puniInputs['set'],
    },
    env,
  });
  const { commit, tree, repositories, settings } = pinned;
  const currentOf = async (kind: 'inspection' | 'plan') => {
    const { root, remote, branch } = repositories.records;
    const { output } = await puni.burokrat.record.current({
      input: { repository: { root, remote, branch }, run: run.runId, kind },
      env,
    });
    return output;
  };
  const named = (puniInputs['supersedes'] ?? '').split(',').map((path) => path.trim());
  const paths = named.filter((path) => path !== '');
  const supersedes = paths.length === 0 ? [] : findSuperseded(paths, await currentOf('inspection'));
  const reconciles = settings.values.reconcile
    ? (await currentOf('plan')).map(({ ref }) => ref)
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
