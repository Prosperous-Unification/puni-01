import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import {
  type PuniAppliedMachine,
  type PuniConvergeApproval,
  type PuniConvergeHost,
  type PuniConvergeNode,
  type PuniConvergePlayOptions,
  type PuniConvergeTarget,
  refusalToApply,
} from '@puni-monorepo/shared-converge';
import {
  describeCause,
  type PuniSpanException,
  settled,
  spanExceptionOf,
} from '@puni-monorepo/shared-failures';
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
import {
  convergeReceiptTasks,
  type PuniConvergeReceiptHost,
  verifiedReceiptOf,
} from './converge-receipt';
import { publicationChannels } from './record-publication';
import { PuniConvergeFailed, PuniRunStateMissing } from './failures';
import { convergeTargetOf } from './converge-target';
import { readLegacyReceipt } from './converge-legacy-receipt';

/** The receipt host publishes only after playbook verification succeeds. */
export interface PuniConvergeSdk {
  readonly converge: PuniConvergeHost;
  readonly receipt: PuniConvergeReceiptHost;
  readonly fileSystem: Parameters<typeof readLegacyReceipt>[0];
}

const ConvergeState = Annotation.Root({
  ...puniChannels,
  ...publicationChannels,
  filed: lastValueChannel<{ readonly path: string }>(),
  commit: lastValueChannel<string>(),
  previewed: lastValueChannel<{
    readonly changed: readonly string[];
    readonly digest: string;
    readonly varsSha256?: string | undefined;
    readonly isTestMachine?: boolean | undefined;
    readonly machine?: PuniAppliedMachine | undefined;
  }>(),
  previewedAt: lastValueChannel<string>(),
  approved: lastValueChannel<string>(),
  approvedInAdvance: lastValueChannel<boolean>(),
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

function runOf(env: PuniServiceCallEnv): { readonly runId: string; readonly executionKey: string } {
  const runId = env.run?.runId;
  const executionKey = env.run?.executionKey;
  if (runId === undefined || executionKey === undefined) {
    throw new PuniConvergeFailed({
      details: {
        reason: 'converge runs only as a task of a workflow run, which has an id and a key',
      },
    });
  }
  return { runId, executionKey };
}

const convergeService = 'puni-converge';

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
  const body = (error: string | undefined, exception?: PuniSpanException): unknown => {
    const span: PuniRunSpan = {
      name: `converge ${step}`,
      traceId: ids.traceId,
      spanId: ids.spanId,
      parentSpanId: attemptSpanIds(runId, executionKey).spanId,
      start,
      end: puni.converge.now(),
      error,
      exception,
      attributes: { ...attributes, 'puni.step': step },
    };
    return otlpTraceBody(convergeService, [span]);
  };
  let update: Update;
  try {
    update = await work({ endpoint, traceparent: ids.traceparent }, node, target);
  } catch (caught) {
    const reason = describeCause(caught);
    // The work's own failure is the one to report; a span the collector does not take changes nothing.
    await settled(puni.converge.send(endpoint, body(reason, spanExceptionOf(caught))));
    throw caught;
  }
  try {
    await puni.converge.send(endpoint, body(undefined));
    return update;
  } catch (cause) {
    // The step is applied; a span the collector did not take is named, not thrown.
    return { ...update, untraced: [`${step}: ${describeCause(cause)}`] };
  }
}

function applicable(
  node: PuniConvergeNode,
  env: PuniServiceCallEnv,
  given = false,
): PuniConvergeNode {
  const refusal = refusalToApply(node, { actor: env.actor.kind, given });
  if (refusal !== undefined) throw new PuniConvergeFailed({ details: { reason: refusal } });
  return node;
}

function approvalOf(state: Shape, env: PuniServiceCallEnv, node: string): PuniConvergeApproval {
  const { previewed, approved, commit } = state;
  const runId = env.run?.runId;
  if (
    previewed?.machine === undefined ||
    previewed.varsSha256 === undefined ||
    previewed.isTestMachine === undefined ||
    approved === undefined ||
    commit === undefined ||
    runId === undefined
  ) {
    throw new PuniRunStateMissing({
      details: { reason: 'the run holds no approved preview of a pinned machine to apply' },
    });
  }
  return {
    ...{ runId, node, digest: approved, commit, varsSha256: previewed.varsSha256 },
    ...{ machine: previewed.machine, isTestMachine: previewed.isTestMachine },
    given: state.approvedInAdvance === true,
  };
}

async function pinned(
  puni: PuniConvergeSdk,
  state: Shape,
  target: PuniConvergeTarget,
  env: PuniServiceCallEnv,
) {
  if (state.commit === undefined)
    throw new PuniRunStateMissing({ details: { reason: 'the run pinned no commit in prepare' } });
  const now = await puni.converge.pin(target, env);
  if (now !== state.commit) {
    throw new PuniConvergeFailed({
      details: {
        reason: `the puni repository moved from ${state.commit.slice(0, 12)} to ${now.slice(0, 12)} since the run was prepared; start a new run`,
      },
    });
  }
  return state.commit;
}

const approveReply = type({ '+': 'reject', digest: 'string', 'given?': 'boolean' });

/** Checks verification before preparing the receipt. Later publication retries never reach apply. */
export const convergeWorkflow: PuniGraphWorkflow<PuniConvergeSdk> = {
  name: 'converge',
  description:
    'Apply an approved playbook, verify the node and publish its receipt. A real node is applied only from the time the owner set in its puniManagedFrom, and an agentproxy node only by the owner.',
  inputs: {
    node: { description: 'The node, by its name in its inventory.' },
    inventory: {
      description:
        "Which inventory names the node: records (the records repository's, the default) or test-vms (the one `puni dash ops vm up` writes).",
      optional: true,
    },
    answer: {
      description:
        'The earlier CLI’s completed converge JSON, including its UTC preview timestamp. Supply the original node and inventory to publish the verified receipt without replaying the apply.',
      optional: true,
    },
    vars: {
      description: 'A JSON file of extra Ansible variables for the playbook.',
      optional: true,
    },
  },
  build: (puni) => {
    const receipt = convergeReceiptTasks<Shape>(puni.receipt, (state, env) => {
      const answer = state.puniInputs['answer'];
      return answer === undefined
        ? verifiedReceiptOf(runOf(env).runId, convergeTargetOf(state.puniInputs, env), state)
        : readLegacyReceipt(puni.fileSystem, env.workspace.root, answer, state.puniInputs);
    });
    return new StateGraph(ConvergeState)
      .addNode(
        ...createTask<Shape, Update>('prepare', {
          run: async (state, env, signal) =>
            traced(puni, state, env, 'prepare', async (_, read, target) => {
              applicable(read, env);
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
              if (play.failed !== undefined)
                throw new PuniConvergeFailed({
                  details: { reason: `the preview failed: ${play.failed}` },
                });
              return {
                previewed: {
                  ...{ changed: play.changed, digest: play.digest, varsSha256: play.varsSha256 },
                  ...{ isTestMachine: play.isTestMachine, machine: play.machine },
                },
                previewedAt: puni.converge.now().toISOString(),
              };
            }),
        }),
      )
      .addNode(
        ...createAgentTask<Shape, Update, typeof approveReply>('approve', {
          performer: 'person',
          instructions:
            'Read the preview: the tasks that would change on the node, and the digest of those changes. To apply exactly these changes, to the machine the preview reached, reply with the digest.',
          input: ({ puniInputs, previewed }) => ({
            node: puniInputs['node'],
            wouldChange: previewed?.changed ?? [],
            digest: previewed?.digest,
          }),
          reply: {
            schema: approveReply,
            judge: async ({ digest, given }, state, env) => {
              const { previewed } = state;
              if (digest !== previewed?.digest) {
                return {
                  kind: 'refused',
                  reason: `the reply names the digest ${digest}, not the preview's ${previewed?.digest ?? '(none)'}`,
                };
              }
              if (given === true) {
                // Given in advance (--yes): only for the test VM the preview reached, still one.
                const now = await puni.converge.node(convergeTargetOf(state.puniInputs, env), env);
                const refusal =
                  previewed.isTestMachine !== true || !now.isTestMachine
                    ? `${now.name} is not a test machine in the preview and now, so a person approves it`
                    : now.address !== previewed.machine?.address
                      ? `${now.name} now leads to ${now.address}, not the previewed machine`
                      : refusalToApply(now, { actor: env.actor.kind, given: true });
                if (refusal !== undefined) return { kind: 'refused', reason: refusal };
              }
              const start =
                state.previewedAt === undefined ? undefined : new Date(state.previewedAt);
              await traced(puni, state, env, 'approve', () => Promise.resolve({}), {
                ...(start === undefined ? {} : { start }),
              });
              return {
                kind: 'accepted',
                update: { approved: digest, approvedInAdvance: given === true },
              };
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
              applicable(read, env, state.approvedInAdvance === true);
              const approval = approvalOf(state, env, read.name);
              const commit = await pinned(puni, state, target, env);
              const play = await puni.converge.play(
                target,
                { mode: 'apply', commit, telemetry, approval, signal },
                env,
              );
              if (play.failed !== undefined)
                throw new PuniConvergeFailed({
                  details: { reason: `the apply failed: ${play.failed}` },
                });
              if (play.applied === undefined) {
                throw new PuniConvergeFailed({
                  details: { reason: 'the host did not say which machine the apply changed' },
                });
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
              applicable(read, env, state.approvedInAdvance === true);
              if (state.applied === undefined)
                throw new PuniRunStateMissing({
                  details: { reason: 'nothing was applied to verify' },
                });
              const approval = approvalOf(state, env, read.name);
              const commit = await pinned(puni, state, target, env);
              const play = await puni.converge.play(
                target,
                { mode: 'verify', commit, telemetry, approval, signal },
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
              if (verified === undefined)
                throw new PuniRunStateMissing({
                  details: { reason: 'the second apply never ran' },
                });
              if (verified.failed !== undefined) {
                throw new PuniConvergeFailed({
                  details: { reason: `the second apply failed: ${verified.failed}` },
                });
              }
              const count = Math.max(verified.changed.length, verified.recapChanged);
              if (count > 0) {
                throw new PuniConvergeFailed({
                  details: {
                    reason: `the second apply changed ${String(count)} tasks, where it must change none: ${verified.changed.join('; ')}`,
                  },
                });
              }
              return Promise.resolve({});
            }),
        }),
      )
      .addConditionalEdges(
        START,
        ({ puniInputs }) => (puniInputs['answer'] === undefined ? 'prepare' : 'receipt'),
        ['prepare', 'receipt'],
      )
      .addEdge('prepare', 'preview')
      .addEdge('preview', 'approve')
      .addEdge('apply', 'verify')
      .addEdge('verify', 'check')
      .addNode(...receipt.save)
      .addNode(...receipt.check)
      .addNode(...receipt.publish)
      .addEdge('check', 'receipt')
      .addEdge('receipt', 'receipt-check')
      .addEdge('receipt-check', 'publish')
      .addConditionalEdges(
        'publish',
        ({ published }) => (published === undefined ? 'receipt-check' : END),
        ['receipt-check', END],
      );
  },
};
