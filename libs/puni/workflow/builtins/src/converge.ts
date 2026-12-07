import { isAbsolute, resolve } from 'node:path';
import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import type {
  PuniAppliedMachine,
  PuniConvergeHost,
  PuniConvergeNode,
  PuniConvergePlayOptions,
  PuniConvergeTarget,
} from '@puni-monorepo/shared-converge';
import type { PuniServiceCallEnv } from '@puni-monorepo/shared-service';
import {
  createAgentTask,
  attemptSpanIds,
  type PuniGraphWorkflow,
  otlpTraceBody,
  puniChannels,
  createTask,
  type PuniRunSpan,
  spanIdsOf,
} from '@puni-monorepo/shared-workflow';
import { type } from 'arktype';
import { lastValueChannel } from './closing';

export interface PuniConvergeSdk {
  readonly converge: PuniConvergeHost;
}

const ConvergeState = Annotation.Root({
  ...puniChannels,
  commit: lastValueChannel<string>(),
  previewed: lastValueChannel<{ readonly changed: readonly string[]; readonly digest: string }>(),
  previewedAt: lastValueChannel<string>(),
  approved: lastValueChannel<string>(),
  applied: lastValueChannel<{
    readonly changed: readonly string[];
    readonly target: PuniAppliedMachine;
  }>(),
  verified: lastValueChannel<{
    readonly changed: readonly string[];
    readonly recapChanged: number;
    readonly failed?: string | undefined;
  }>(),
  untraced: Annotation<readonly string[]>({
    reducer: (current, update) => [...current, ...update],
    default: () => [],
  }),
});
type Shape = typeof ConvergeState.State;
type Update = typeof ConvergeState.Update;

export function convergeTargetOf(
  inputs: Readonly<Record<string, string>>,
  env: PuniServiceCallEnv,
): PuniConvergeTarget {
  const node = (inputs['node'] ?? '').trim();
  if (node === '') throw new Error('the input node is missing');
  const inventory = inputs['inventory'] ?? 'records';
  if (inventory !== 'records' && inventory !== 'test-vms') {
    throw new Error(`the input inventory is ${inventory}, which is neither records nor test-vms`);
  }
  const cwd = env.workspace.root;
  const given = inputs['vars'];
  const vars =
    given === undefined || given === ''
      ? undefined
      : isAbsolute(given)
        ? given
        : resolve(cwd, given);
  return { node, inventory, cwd, ...(vars === undefined ? {} : { vars }) };
}

/** A real server marked `test` by mistake is refused too: its alias must point straight at a loopback address. */
export function refusalToApply(node: PuniConvergeNode): string | undefined {
  if (!node.isTestMachine) {
    return `${node.name} is not a test machine (its inventory does not say test: true); changes are applied only to test machines, and a real server is only previewed`;
  }
  return node.addressRefusal;
}

function runOf(env: PuniServiceCallEnv): { readonly runId: string; readonly executionKey: string } {
  const runId = env.run?.runId;
  const executionKey = env.run?.executionKey;
  if (runId === undefined || executionKey === undefined) {
    throw new Error('converge runs only as a task of a workflow run, which has an id and a key');
  }
  return { runId, executionKey };
}

const convergeService = 'puni-converge';

/** Once `work` has succeeded, a span that cannot be sent never undoes it: the step is named in `untraced` instead. */
async function traced(
  puni: PuniConvergeSdk,
  state: Shape,
  env: PuniServiceCallEnv,
  step: string,
  work: (
    telemetry: PuniConvergePlayOptions['telemetry'],
    node: PuniConvergeNode,
    target: PuniConvergeTarget,
  ) => Promise<Update>,
  options: { readonly start?: Date } = {},
): Promise<Update> {
  const endpoint = await puni.converge.collector(env);
  const start = options.start ?? puni.converge.now();
  const { runId, executionKey } = runOf(env);
  const ids = spanIdsOf(runId, `converge:${executionKey}`);
  const target = convergeTargetOf(state.puniInputs, env);
  const node = await puni.converge.node(target, env);
  const attributes = {
    'puni.run.id': runId,
    'puni.node': node.name,
    'puni.node.type': node.type,
  };
  const body = (error: string | undefined): unknown => {
    const span: PuniRunSpan = {
      name: `converge ${step}`,
      traceId: ids.traceId,
      spanId: ids.spanId,
      parentSpanId: attemptSpanIds(runId, executionKey).spanId,
      start,
      end: puni.converge.now(),
      error,
      attributes: { ...attributes, 'puni.step': step },
    };
    return otlpTraceBody(convergeService, [span]);
  };
  let update: Update;
  try {
    update = await work({ endpoint, traceparent: ids.traceparent }, node, target);
  } catch (caught) {
    const reason = caught instanceof Error ? caught.message : String(caught);
    await puni.converge.send(endpoint, body(reason)).catch(() => undefined);
    throw caught;
  }
  try {
    await puni.converge.send(endpoint, body(undefined));
    return update;
  } catch {
    return { ...update, untraced: [step] };
  }
}

function applicable(node: PuniConvergeNode): PuniConvergeNode {
  const refusal = refusalToApply(node);
  if (refusal !== undefined) throw new Error(refusal);
  return node;
}

async function pinned(
  puni: PuniConvergeSdk,
  state: Shape,
  target: PuniConvergeTarget,
  env: PuniServiceCallEnv,
) {
  if (state.commit === undefined) throw new Error('the run pinned no commit in prepare');
  const now = await puni.converge.pin(target, env);
  if (now !== state.commit) {
    throw new Error(
      `the puni repository moved from ${state.commit.slice(0, 12)} to ${now.slice(0, 12)} since the run was prepared; start a new run`,
    );
  }
  return state.commit;
}

const approveReply = type({ '+': 'reject', digest: 'string' });

export const convergeWorkflow: PuniGraphWorkflow<PuniConvergeSdk> = {
  name: 'converge',
  description:
    "Bring a node to what its type's playbook says: check, preview, a person's approval, apply to a test machine only, then apply again to see nothing changes.",
  inputs: {
    node: { description: 'The node, by its name in its inventory.' },
    inventory: {
      description:
        "Which inventory names the node: records (the records repository's, the default) or test-vms (the one `puni dash ops vm up` writes).",
      optional: true,
    },
    vars: {
      description: 'A JSON file of extra Ansible variables for the playbook.',
      optional: true,
    },
  },
  build: (puni) =>
    new StateGraph(ConvergeState)
      .addNode(
        ...createTask<Shape, Update>('prepare', {
          run: async (state, env, signal) =>
            traced(puni, state, env, 'prepare', async (_, __, target) => {
              const commit = await puni.converge.pin(target, env);
              await puni.converge.prepare(target, commit, env, signal);
              return { commit };
            }),
        }),
      )
      .addNode(
        ...createTask<Shape, Update>('preview', {
          run: async (state, env, signal) =>
            traced(puni, state, env, 'preview', async (telemetry, _, target) => {
              const commit = await pinned(puni, state, target, env);
              const play = await puni.converge.play(
                target,
                { mode: 'preview', commit, telemetry, signal },
                env,
              );
              if (play.failed !== undefined) throw new Error(`the preview failed: ${play.failed}`);
              return {
                previewed: { changed: play.changed, digest: play.digest },
                previewedAt: puni.converge.now().toISOString(),
              };
            }),
        }),
      )
      .addNode(
        ...createAgentTask<Shape, Update, typeof approveReply>('approve', {
          performer: 'person',
          instructions:
            'Read the preview: the tasks that would change on the node, and the digest of those changes. To apply exactly these changes, reply with the digest. Changes are applied only to a test machine.',
          input: ({ puniInputs, previewed }) => ({
            node: puniInputs['node'],
            wouldChange: previewed?.changed ?? [],
            digest: previewed?.digest,
          }),
          reply: {
            schema: approveReply,
            judge: async ({ digest }, state, env) => {
              if (digest !== state.previewed?.digest) {
                return {
                  kind: 'refused',
                  reason: `the reply names the digest ${digest}, not the preview's ${state.previewed?.digest ?? '(none)'}`,
                };
              }
              const start =
                state.previewedAt === undefined ? undefined : new Date(state.previewedAt);
              await traced(puni, state, env, 'approve', () => Promise.resolve({}), {
                ...(start === undefined ? {} : { start }),
              });
              return { kind: 'accepted', update: { approved: digest } };
            },
          },
          then: 'apply',
        }),
      )
      .addNode(
        ...createTask<Shape, Update>('apply', {
          run: async (state, env, signal) => {
            if (state.applied !== undefined) return {};
            return traced(puni, state, env, 'apply', async (telemetry, read, target) => {
              applicable(read);
              const commit = await pinned(puni, state, target, env);
              const again = await puni.converge.play(
                target,
                { mode: 'preview', commit, telemetry, signal },
                env,
              );
              if (again.failed !== undefined) {
                throw new Error(`the preview before applying failed: ${again.failed}`);
              }
              if (again.digest !== state.approved) {
                throw new Error(
                  `the preview changed since it was approved: approved ${state.approved ?? '(none)'}, now ${again.digest}; start a new run to approve the new one`,
                );
              }
              const play = await puni.converge.play(
                target,
                { mode: 'apply', commit, telemetry, signal },
                env,
              );
              if (play.failed !== undefined) throw new Error(`the apply failed: ${play.failed}`);
              if (play.applied === undefined) {
                throw new Error('the host did not say which machine the apply changed');
              }
              return { applied: { changed: play.changed, target: play.applied } };
            });
          },
        }),
      )
      .addNode(
        ...createTask<Shape, Update>('verify', {
          run: async (state, env, signal) => {
            if (state.verified !== undefined) return {};
            return traced(puni, state, env, 'verify', async (telemetry, read, target) => {
              applicable(read);
              if (state.applied === undefined) throw new Error('nothing was applied to verify');
              const commit = await pinned(puni, state, target, env);
              const play = await puni.converge.play(
                target,
                { mode: 'apply', commit, telemetry, expected: state.applied.target, signal },
                env,
              );
              return {
                verified: {
                  changed: play.changed,
                  recapChanged: play.recapChanged,
                  ...(play.failed === undefined ? {} : { failed: play.failed }),
                },
              };
            });
          },
        }),
      )
      .addNode(
        ...createTask<Shape, Update>('check', {
          run: async (state, env) =>
            traced(puni, state, env, 'check', () => {
              const { verified } = state;
              if (verified === undefined) throw new Error('the second apply never ran');
              if (verified.failed !== undefined) {
                throw new Error(`the second apply failed: ${verified.failed}`);
              }
              const count = Math.max(verified.changed.length, verified.recapChanged);
              if (count > 0) {
                throw new Error(
                  `the second apply changed ${String(count)} tasks, where it must change none: ${verified.changed.join('; ')}`,
                );
              }
              return Promise.resolve({});
            }),
        }),
      )
      .addEdge(START, 'prepare')
      .addEdge('prepare', 'preview')
      .addEdge('preview', 'approve')
      .addEdge('apply', 'verify')
      .addEdge('verify', 'check')
      .addEdge('check', END),
};
