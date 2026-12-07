import { describeCause } from '@puni-monorepo/shared-failures';
import type { PuniServiceCallEnv } from './env';
import { PuniEnvOutsideCall } from './failures';

/** One call's bag: the service's own input, and the env it runs in. */
export interface PuniServiceCall<Input> {
  readonly input: Input;
  readonly env: PuniServiceCallEnv;
}

/**
 * What {@link callService} records about every call, beside its output: the service that ran (its
 * command path, such as `burokrat repo init`), the puni version, when it started and finished as
 * ISO 8601 instants from the host's clock, the host's id, and the workflow task it ran for, if any.
 */
export interface PuniServiceCallMeta {
  readonly service: string;
  readonly puniVersion: string;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly host: string;
  readonly run?: PuniServiceCallEnv['run'];
  /** What went wrong around a call that still answered, such as its container not closing. */
  readonly warnings?: readonly string[] | undefined;
}

/** A call's result: the service's output and the call's {@link PuniServiceCallMeta}. */
export interface PuniServiceCallResult<Output> {
  readonly output: Output;
  readonly meta: PuniServiceCallMeta;
}

/**
 * A capability, called with one {@link PuniServiceCall} and answering with its output, which is data,
 * never text formatted for a person. `name` is its command path. A service never builds
 * {@link PuniServiceCallMeta}: {@link callService} adds it, so every call carries the same fields. A failure is
 * thrown as the service's named exception.
 */
export interface PuniService<Input, Output> {
  readonly name: string;
  run(call: PuniServiceCall<Input>): Promise<{ readonly output: Output }>;
}

/** The services one call container holds, by key. */
export interface PuniServiceCallContainer<Services> {
  resolve<Key extends keyof Services>(key: Key): Services[Key];
  close(): Promise<void>;
}

/**
 * What {@link callService} needs of a host: a way to open one call's child container holding
 * `env`, the host's clock, and the running puni's version.
 */
export interface PuniServiceHost<Services> {
  openCall(env: PuniServiceCallEnv): PuniServiceCallContainer<Services>;
  readonly clock: { now(): Date };
  readonly puniVersion: string;
}

/**
 * Runs one call of the service `select` picks from the call's container: opens a child container
 * holding `call.env`, resolves the service from it, runs it, and closes the container whether the
 * service answered or threw, which disposes everything the call acquired. Answers with the output
 * and the call's {@link PuniServiceCallMeta}; a service's failure propagates once the container is closed, and
 * when closing fails as well, both are thrown as an `AggregateError`, the service's failure first.
 * A call that answered keeps its answer when its container then fails to close, the failure
 * named in `meta.warnings`, so work that succeeded is never reported as failed.
 */
export async function callService<Services, Input, Output>(
  host: PuniServiceHost<Services>,
  select: (container: PuniServiceCallContainer<Services>) => PuniService<Input, Output>,
  call: PuniServiceCall<Input>,
): Promise<PuniServiceCallResult<Output>> {
  const startedAt = host.clock.now().toISOString();
  const container = host.openCall(call.env);
  let service: PuniService<Input, Output>;
  let answer: { readonly output: Output };
  try {
    service = select(container);
    answer = await service.run(call);
  } catch (failure) {
    await container.close().catch((closeFailure: unknown) => {
      throw new AggregateError(
        [failure, closeFailure],
        'a service failed, then its call did not close',
      );
    });
    throw failure;
  }
  const warnings: string[] = [];
  await container.close().catch((closeFailure: unknown) => {
    warnings.push(`the call's container did not close: ${describeCause(closeFailure)}`);
  });
  return {
    output: answer.output,
    meta: {
      service: service.name,
      puniVersion: host.puniVersion,
      startedAt,
      finishedAt: host.clock.now().toISOString(),
      host: call.env.host.id,
      ...(call.env.run === undefined ? {} : { run: call.env.run }),
      ...(warnings.length === 0 ? {} : { warnings }),
    },
  };
}

/**
 * The provider a host registers for its env, scoped one per container, so only a call's child
 * container, which replaces it with the call's env, ever holds one. Resolving it anywhere else
 * throws {@link PuniEnvOutsideCall}.
 */
export function envOutsideCall(): PuniServiceCallEnv {
  throw new PuniEnvOutsideCall({ details: {} });
}

/**
 * The {@link PuniService} named `name` over a capability that works from a workspace root: each call
 * runs `work` with its env's workspace root and its input, and answers with what it returns.
 */
export function serviceOf<Input, Output>(
  name: string,
  work: (root: string, input: Input) => Output,
): PuniService<Input, Output> {
  return {
    name,
    run: ({ input, env }) =>
      Promise.resolve().then(() => ({ output: work(env.workspace.root, input) })),
  };
}

/** What a service takes and what it answers, the two types a {@link PuniServiceTable} entry is typed from. */
export interface PuniServiceSignature {
  readonly input: unknown;
  readonly output: unknown;
}

/**
 * A command's three types: the request its parser yields, whose `kind` is its command path, the
 * input of its service, and that service's output. A group declares one entry per command, keyed
 * by the path, and every table of the group is typed from it.
 */
export interface PuniCommandSignature extends PuniServiceSignature {
  readonly request: { readonly kind: string };
}

/**
 * Services by path, each typed from what it takes and answers: a group's commands, typed from
 * their {@link PuniCommandSignature}s, or any other operations, such as those only workflows call.
 */
export type PuniServiceTable<
  Signatures extends { readonly [Path in keyof Signatures]: PuniServiceSignature },
> = {
  readonly [Path in keyof Signatures]: PuniService<
    Signatures[Path]['input'],
    Signatures[Path]['output']
  >;
};
