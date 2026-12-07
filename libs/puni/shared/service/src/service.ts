import { describeCause } from '@puni-monorepo/shared-failures';
import type { PuniServiceCallEnv } from './env';
import { PuniEnvOutsideCall } from './failures';

export interface PuniServiceCall<Input> {
  readonly input: Input;
  readonly env: PuniServiceCallEnv;
}

export interface PuniServiceCallMeta {
  readonly service: string;
  readonly puniVersion: string;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly host: string;
  readonly run?: PuniServiceCallEnv['run'];
  readonly warnings?: readonly string[] | undefined;
}

export interface PuniServiceCallResult<Output> {
  readonly output: Output;
  readonly meta: PuniServiceCallMeta;
}

export interface PuniService<Input, Output> {
  readonly name: string;
  run(call: PuniServiceCall<Input>): Promise<{ readonly output: Output }>;
}

export interface PuniServiceCallContainer<Services> {
  resolve<Key extends keyof Services>(key: Key): Services[Key];
  close(): Promise<void>;
}

export interface PuniServiceHost<Services> {
  openCall(env: PuniServiceCallEnv): PuniServiceCallContainer<Services>;
  readonly clock: { now(): Date };
  readonly puniVersion: string;
}

/** An answer survives a container that fails to close, named in `meta.warnings`, so success stays success. */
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

export function envOutsideCall(): PuniServiceCallEnv {
  throw new PuniEnvOutsideCall({ details: {} });
}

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

export interface PuniServiceSignature {
  readonly input: unknown;
  readonly output: unknown;
}

export interface PuniCommandSignature extends PuniServiceSignature {
  readonly request: { readonly kind: string };
}

export type PuniServiceTable<
  Signatures extends { readonly [Path in keyof Signatures]: PuniServiceSignature },
> = {
  readonly [Path in keyof Signatures]: PuniService<
    Signatures[Path]['input'],
    Signatures[Path]['output']
  >;
};
