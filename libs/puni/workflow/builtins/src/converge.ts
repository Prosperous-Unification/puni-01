import { Annotation, END, START, StateGraph } from '@langchain/langgraph';
import type { Env } from '@puni-monorepo/shared-service';
import {
  agentTask,
  type GraphWorkflow,
  puniChannels,
  runTask,
} from '@puni-monorepo/shared-workflow';
import { type } from 'arktype';
import { type ConvergeSpan, convergeIdsOf, otlpTraceBody } from './converge-trace';
import { isPrivateAddress } from './private-address';

/**
 * The node a converge run works on: its name, which inventory names it (the records
 * repository's, or the test VMs' that `puni dash ops vm up` writes), and the file of extra
 * Ansible variables, when one is given.
 */
export interface ConvergeTarget {
  readonly node: string;
  readonly inventory: 'records' | 'test-vms';
  readonly vars?: string | undefined;
}

/**
 * A node as its inventory gives it, read again each time a step asks: its name, its type (which
 * chooses the playbook), whether it is a throwaway test machine, the SSH alias that reaches it,
 * and the address that alias points at, as `ssh -G` reads it.
 */
export interface ConvergeNode {
  readonly name: string;
  readonly type: string;
  readonly test: boolean;
  readonly ssh: string;
  readonly address: string;
}

/** Where Ansible sends its spans: the collector's OTLP/HTTP base address, and the parent span. */
export interface ConvergeTelemetry {
  readonly endpoint: string;
  readonly traceparent: string;
}

/**
 * What one run of the playbook did, or would do in a preview: the names of the tasks that
 * changed, the digest of what changed (see the host), and why it failed, when it did.
 */
export interface ConvergePlay {
  readonly changed: readonly string[];
  readonly digest: string;
  readonly failed?: string | undefined;
}

/**
 * The part of the host `converge` calls. Each call that reads the node reads its inventory again,
 * so a node that stopped being a test machine is seen at once.
 */
export interface ConvergeSdk {
  readonly converge: {
    /**
     * The collector's OTLP/HTTP base address from the host's `telemetry.json`.
     *
     * @throws naming `telemetry.json` when the host has none, or it cannot be used.
     */
    collector(env: Env): Promise<string>;
    /**
     * The node `target` names.
     *
     * @throws when the inventory does not name it, or names it with no type.
     */
    node(target: ConvergeTarget, env: Env): Promise<ConvergeNode>;
    /**
     * Checks the node's playbook: its syntax, then `ansible-lint`.
     *
     * @throws with what failed.
     */
    prepare(target: ConvergeTarget, node: ConvergeNode, env: Env): Promise<void>;
    /** Runs the node's playbook as a preview (check mode with a diff), or applies it. */
    play(
      target: ConvergeTarget,
      node: ConvergeNode,
      mode: 'preview' | 'apply',
      telemetry: ConvergeTelemetry,
      env: Env,
    ): Promise<ConvergePlay>;
    /** Sends an OTLP/HTTP JSON body of spans to the collector at `endpoint`. */
    send(endpoint: string, body: unknown): Promise<void>;
    /** The time now, which each span's start and end are read from. */
    now(): Date;
  };
}

const latest = <Value>() =>
  Annotation<Value | undefined>({ reducer: (_, next) => next, default: () => undefined });

/** What a preview found: the tasks that would change, and their digest. */
interface Preview {
  readonly changed: readonly string[];
  readonly digest: string;
}

/**
 * `converge`'s state: puni's channels; the preview and when it ended; the digest a person
 * approved; and what the apply and the second apply changed.
 */
const ConvergeState = Annotation.Root({
  ...puniChannels,
  previewed: latest<Preview>(),
  previewedAt: latest<string>(),
  approved: latest<string>(),
  applied: latest<readonly string[]>(),
  verified: latest<readonly string[]>(),
});
type Shape = typeof ConvergeState.State;
type Update = typeof ConvergeState.Update;

/**
 * The target the run's inputs name.
 *
 * @throws naming the input that is missing or not one of its values.
 */
export function convergeTargetOf(inputs: Readonly<Record<string, string>>): ConvergeTarget {
  const node = (inputs['node'] ?? '').trim();
  if (node === '') throw new Error('the input node is missing');
  const inventory = inputs['inventory'] ?? 'records';
  if (inventory !== 'records' && inventory !== 'test-vms') {
    throw new Error(`the input inventory is ${inventory}, which is neither records nor test-vms`);
  }
  const vars = inputs['vars'];
  return { node, inventory, ...(vars === undefined || vars === '' ? {} : { vars }) };
}

/**
 * Why changes may not be applied to `node`, or `undefined` when they may. In this build they may
 * be applied only to a throwaway test machine (`test: true` in its inventory) whose SSH alias
 * points at a loopback or private address, so a real server marked `test` by mistake is refused
 * too. Real servers are only ever previewed.
 */
export function applyRefusal(node: ConvergeNode): string | undefined {
  if (!node.test) {
    return `${node.name} is not a test machine (its inventory does not say test: true); changes are applied only to test machines, and a real server is only previewed`;
  }
  if (!isPrivateAddress(node.address)) {
    return `${node.name} is marked test, but its SSH alias points at ${node.address}, which is not a loopback or private address; a test machine must be one`;
  }
  return undefined;
}

/** The run id of `env`, which every span's ids come from. */
function runIdOf(env: Env): string {
  const runId = env.run?.runId;
  if (runId === undefined) throw new Error('converge runs only as a workflow run, which has an id');
  return runId;
}

/**
 * Runs `work` as the step `step` of the run, sending the step's span to the collector when it
 * ends, as a child of the run's span; `work` is given the step's `traceparent`, which Ansible's
 * spans are children of. A step that fails also sends the run's span, ended in error; `last`
 * sends it ended well once the step succeeds.
 */
async function traced<Value>(
  puni: ConvergeSdk,
  state: Shape,
  env: Env,
  step: string,
  work: (telemetry: ConvergeTelemetry, node: ConvergeNode) => Promise<Value>,
  options: { readonly last?: boolean; readonly start?: Date } = {},
): Promise<Value> {
  const endpoint = await puni.converge.collector(env);
  const start = options.start ?? puni.converge.now();
  const runId = runIdOf(env);
  const ids = convergeIdsOf(runId);
  const target = convergeTargetOf(state.puniInputs);
  const node = await puni.converge.node(target, env);
  const attributes = {
    'puni.run.id': runId,
    'puni.node': node.name,
    'puni.node.type': node.type,
  };
  const spans = (error: string | undefined, withRun: boolean): ConvergeSpan[] => {
    const end = puni.converge.now();
    const stepSpan: ConvergeSpan = {
      name: `converge ${step}`,
      traceId: ids.traceId,
      spanId: ids.stepSpanId(step),
      parentSpanId: ids.runSpanId,
      start,
      end,
      error,
      attributes: { ...attributes, 'puni.step': step },
    };
    const runStart = env.run === undefined ? start : new Date(env.run.startedAt);
    const runSpan: ConvergeSpan = {
      name: `converge ${node.name}`,
      traceId: ids.traceId,
      spanId: ids.runSpanId,
      start: runStart,
      end,
      error: error === undefined ? undefined : `${step}: ${error}`,
      attributes,
    };
    return withRun ? [stepSpan, runSpan] : [stepSpan];
  };
  let value: Value;
  try {
    value = await work({ endpoint, traceparent: ids.stepTraceparent(step) }, node);
  } catch (caught) {
    const reason = caught instanceof Error ? caught.message : String(caught);
    await puni.converge.send(endpoint, otlpTraceBody(spans(reason, true))).catch(() => undefined);
    throw caught;
  }
  await puni.converge.send(endpoint, otlpTraceBody(spans(undefined, options.last === true)));
  return value;
}

/**
 * The node `node` once changes may be applied to it.
 *
 * @throws naming why not: see {@link applyRefusal}.
 */
function applicable(node: ConvergeNode): ConvergeNode {
  const refusal = applyRefusal(node);
  if (refusal !== undefined) throw new Error(refusal);
  return node;
}

const approveReply = type({ '+': 'reject', digest: 'string' });

/**
 * `converge`: brings a node to what its type's playbook says, in five steps. `prepare` checks the
 * playbook's syntax and lints it. `preview` runs it in check mode with a diff, and keeps the
 * digest of what would change. `approve` is a person's: they read the preview and answer with its
 * digest. `apply` refuses a node that is not a test machine, or whose SSH alias does not point at
 * a loopback or private address; previews again, and refuses when the digest is not the approved
 * one; then applies. `verify` applies again, which must change nothing. Every step reads the
 * collector's address from the host's `telemetry.json` and refuses without one, sends its span
 * as a child of the run's span, and gives Ansible its span as `TRACEPARENT`, so each Ansible task
 * is a child of the step.
 */
export const converge: GraphWorkflow<ConvergeSdk> = {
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
      description: 'A JSON or YAML file of extra Ansible variables for the playbook.',
      optional: true,
    },
  },
  build: (puni) =>
    new StateGraph(ConvergeState)
      .addNode(
        ...runTask<Shape, Update>('prepare', {
          run: async (state, env) =>
            traced(puni, state, env, 'prepare', async (_, node) => {
              await puni.converge.prepare(convergeTargetOf(state.puniInputs), node, env);
              return {};
            }),
        }),
      )
      .addNode(
        ...runTask<Shape, Update>('preview', {
          run: async (state, env) =>
            traced(puni, state, env, 'preview', async (telemetry, node) => {
              const target = convergeTargetOf(state.puniInputs);
              const play = await puni.converge.play(target, node, 'preview', telemetry, env);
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
              await traced(puni, state, env, 'approve', () => Promise.resolve(undefined), {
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
          run: async (state, env) =>
            traced(puni, state, env, 'apply', async (telemetry, read) => {
              const node = applicable(read);
              const target = convergeTargetOf(state.puniInputs);
              const again = await puni.converge.play(target, node, 'preview', telemetry, env);
              if (again.failed !== undefined) {
                throw new Error(`the preview before applying failed: ${again.failed}`);
              }
              if (again.digest !== state.approved) {
                throw new Error(
                  `the preview changed since it was approved: approved ${state.approved ?? '(none)'}, now ${again.digest}; start a new run to approve the new one`,
                );
              }
              const play = await puni.converge.play(target, node, 'apply', telemetry, env);
              if (play.failed !== undefined) throw new Error(`the apply failed: ${play.failed}`);
              return { applied: play.changed };
            }),
        }),
      )
      .addNode(
        ...runTask<Shape, Update>('verify', {
          run: async (state, env) =>
            traced(
              puni,
              state,
              env,
              'verify',
              async (telemetry, read) => {
                const node = applicable(read);
                const target = convergeTargetOf(state.puniInputs);
                const play = await puni.converge.play(target, node, 'apply', telemetry, env);
                if (play.failed !== undefined) {
                  throw new Error(`the second apply failed: ${play.failed}`);
                }
                if (play.changed.length > 0) {
                  throw new Error(
                    `the second apply changed ${String(play.changed.length)} tasks, where it must change none: ${play.changed.join('; ')}`,
                  );
                }
                return { verified: play.changed };
              },
              { last: true },
            ),
        }),
      )
      .addEdge(START, 'prepare')
      .addEdge('prepare', 'preview')
      .addEdge('preview', 'approve')
      .addEdge('apply', 'verify')
      .addEdge('verify', END),
};
