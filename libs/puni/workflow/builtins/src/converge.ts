import { isAbsolute, resolve } from 'node:path';
import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import type { PuniServiceCallEnv } from '@puni-monorepo/shared-service';
import {
  agentTask,
  attemptSpanIds,
  type PuniGraphWorkflow,
  otlpTraceBody,
  puniChannels,
  runTask,
  type PuniRunSpan,
  spanIdsOf,
} from '@puni-monorepo/shared-workflow';
import { type } from 'arktype';

/**
 * The node a converge run works on: its name, which inventory names it (the records
 * repository's, or the test VMs' that `puni dash ops vm up` writes), the file of extra Ansible
 * variables as an absolute path, when one is given, and the directory the run works in.
 */
export interface PuniConvergeTarget {
  readonly node: string;
  readonly inventory: 'records' | 'test-vms';
  readonly vars?: string | undefined;
  readonly cwd: string;
}

/**
 * A node as its inventory gives it, read again each time a step asks: its name, its type (which
 * chooses the playbook), whether it is a throwaway test machine, the SSH alias that reaches it,
 * the address that alias points at, and why changes may not be applied through that alias, when
 * the host says they may not.
 */
export interface PuniConvergeNode {
  readonly name: string;
  readonly type: string;
  readonly test: boolean;
  readonly ssh: string;
  readonly address: string;
  readonly addressRefusal?: string | undefined;
}

/** The machine an apply changed: its address, port and SSH user, and a hash of its host keys. */
export interface PuniAppliedTarget {
  readonly address: string;
  readonly port: number;
  readonly user: string;
  readonly hostKey: string;
}

/**
 * What one run of the playbook did, or would do in a preview: the names of the tasks that
 * changed, how many changed tasks Ansible's recap counts, the digest of the changes, why it
 * failed when it did, the file holding Ansible's whole output, and for an apply, the machine it
 * changed.
 */
export interface PuniConvergePlay {
  readonly changed: readonly string[];
  readonly recapChanged: number;
  readonly digest: string;
  readonly failed?: string | undefined;
  readonly log: string;
  readonly applied?: PuniAppliedTarget | undefined;
}

/**
 * How the host runs the playbook: as a preview or an apply, from the pinned commit, sending
 * Ansible's spans as children of `telemetry.traceparent`; for the second apply, the machine the
 * first changed, which it must find again; and the step's signal, which stops it.
 */
export interface PuniConvergeRun {
  readonly mode: 'preview' | 'apply';
  readonly commit: string;
  readonly telemetry: { readonly endpoint: string; readonly traceparent?: string | undefined };
  readonly expected?: PuniAppliedTarget | undefined;
  readonly signal?: AbortSignal | undefined;
}

/**
 * The part of the host `converge` calls. Each call that reads the node reads its inventory again,
 * so a node that stopped being a test machine is seen at once; and the host's `play` guards an
 * apply itself, so these checks are not the only ones.
 */
export interface PuniConvergeSdk {
  readonly converge: {
    /**
     * The collector's OTLP/HTTP base address from the host's `telemetry.json`.
     *
     * @throws naming `telemetry.json` when the host has none, or it cannot be used.
     */
    collector(env: PuniServiceCallEnv): Promise<string>;
    /**
     * The node `target` names.
     *
     * @throws when the inventory does not name it, or names it with no type.
     */
    node(target: PuniConvergeTarget, env: PuniServiceCallEnv): Promise<PuniConvergeNode>;
    /**
     * The commit of the puni repository the playbooks are taken from.
     *
     * @throws when `infra/ansible` has changes not committed.
     */
    pin(target: PuniConvergeTarget, env: PuniServiceCallEnv): Promise<string>;
    /**
     * Checks the playbook of `commit`: its syntax, then `ansible-lint`.
     *
     * @throws with what failed.
     */
    prepare(
      target: PuniConvergeTarget,
      commit: string,
      env: PuniServiceCallEnv,
      signal?: AbortSignal,
    ): Promise<void>;
    /**
     * Runs the playbook as `run` says.
     *
     * @throws when the host refuses it before anything runs.
     */
    play(
      target: PuniConvergeTarget,
      run: PuniConvergeRun,
      env: PuniServiceCallEnv,
    ): Promise<PuniConvergePlay>;
    /** Sends an OTLP/HTTP JSON body of spans to the collector at `endpoint`. */
    send(endpoint: string, body: unknown): Promise<void>;
    /** The time now, which each span's start and end are read from. */
    now(): Date;
  };
}

const latest = <Value>() =>
  Annotation<Value | undefined>({ reducer: (_, next) => next, default: () => undefined });

/**
 * `converge`'s state: puni's channels; the pinned commit; the preview, when it ended, and the
 * digest a person approved; what the apply changed and on which machine; what the second apply
 * did, kept before it is judged; and the steps whose spans could not be sent.
 */
const ConvergeState = Annotation.Root({
  ...puniChannels,
  commit: latest<string>(),
  previewed: latest<{ readonly changed: readonly string[]; readonly digest: string }>(),
  previewedAt: latest<string>(),
  approved: latest<string>(),
  applied: latest<{ readonly changed: readonly string[]; readonly target: PuniAppliedTarget }>(),
  verified: latest<{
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

/**
 * The target the run's inputs name, its vars file read from the run's workspace when relative.
 *
 * @throws naming the input that is missing or not one of its values.
 */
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

/**
 * Why changes may not be applied to `node`, or `undefined` when they may. In this build they may
 * be applied only to a throwaway test machine (`test: true` in its inventory) whose SSH alias
 * points straight at a loopback address, as the host checks it; so a real server marked `test` by
 * mistake is refused too. Real servers are only ever previewed.
 */
export function applyRefusal(node: PuniConvergeNode): string | undefined {
  if (!node.test) {
    return `${node.name} is not a test machine (its inventory does not say test: true); changes are applied only to test machines, and a real server is only previewed`;
  }
  return node.addressRefusal;
}

/**
 * The run id of `env` and the key of the task attempt it runs, which every span's ids come from.
 *
 * @throws when `env` is not a task's in a workflow run, which has both.
 */
function runOf(env: PuniServiceCallEnv): { readonly runId: string; readonly executionKey: string } {
  const runId = env.run?.runId;
  const executionKey = env.run?.executionKey;
  if (runId === undefined || executionKey === undefined) {
    throw new Error('converge runs only as a task of a workflow run, which has an id and a key');
  }
  return { runId, executionKey };
}

/** The service converge sends its spans as. */
const convergeService = 'puni-converge';

/**
 * Runs `work` as the step `step` of the run, then sends the step's span to the collector, as a
 * child of the span of the task attempt that runs it, which the engine sends; `work` is given the
 * step's `traceparent`, which Ansible's spans are children of. A step that fails sends its span
 * ended in error. Once `work` has succeeded, a span that cannot be sent never undoes it: the step
 * is named in `untraced` instead.
 */
async function traced(
  puni: PuniConvergeSdk,
  state: Shape,
  env: PuniServiceCallEnv,
  step: string,
  work: (
    telemetry: PuniConvergeRun['telemetry'],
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

/**
 * The node `node` once changes may be applied to it.
 *
 * @throws naming why not: see {@link applyRefusal}.
 */
function applicable(node: PuniConvergeNode): PuniConvergeNode {
  const refusal = applyRefusal(node);
  if (refusal !== undefined) throw new Error(refusal);
  return node;
}

/**
 * The commit the run pinned, once the puni repository is still at it.
 *
 * @throws when the run pinned none, or the repository moved since.
 */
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

/**
 * `converge`: brings a node to what its type's playbook says, in six steps.
 *
 * 1. `prepare` pins the puni repository's commit, refusing uncommitted playbooks, then checks
 *    the playbook's syntax and lints it. Every later step uses that commit's playbooks.
 * 2. `preview` runs it in check mode with a diff, and keeps the digest of what would change.
 * 3. `approve` is a person's: they read the preview and answer with its digest.
 * 4. `apply` refuses a node that is not a test machine, or whose alias does not point straight at
 *    a loopback address; refuses a repository that moved; previews again and refuses a digest
 *    that is not the approved one; then applies, and keeps what it changed and on which machine.
 * 5. `verify` applies again, on the same machine, and keeps what that did.
 * 6. `check` fails unless the second apply succeeded and changed nothing.
 *
 * A step already done is not done again when a run is continued: `apply` and `verify` keep their
 * outcome before anything judges it. Every step reads the collector's address from the host's
 * `telemetry.json` and refuses without one, sends its span as a child of its task attempt's span,
 * and gives Ansible its span as `TRACEPARENT`, so each Ansible task is under its step.
 */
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
        ...runTask<Shape, Update>('prepare', {
          run: async (state, env, signal) =>
            traced(puni, state, env, 'prepare', async (_, __, target) => {
              const commit = await puni.converge.pin(target, env);
              await puni.converge.prepare(target, commit, env, signal);
              return { commit };
            }),
        }),
      )
      .addNode(
        ...runTask<Shape, Update>('preview', {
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
        ...agentTask<Shape, Update, typeof approveReply>('approve', {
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
        ...runTask<Shape, Update>('apply', {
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
        ...runTask<Shape, Update>('verify', {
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
        ...runTask<Shape, Update>('check', {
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
