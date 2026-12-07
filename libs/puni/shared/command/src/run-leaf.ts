import {
  PuniCallDefective,
  PuniCallRefused,
  type PuniServiceCallEnv,
  type PuniService,
  type PuniServiceResult,
} from '@puni-monorepo/shared-service';
import type { PuniLeafCommand, PuniCommandExitCode, PuniCommandIo } from './command';

/**
 * Runs one leaf from the command line: `command` turns `request` into its service's input,
 * `call` runs the service, and `command` prints its output and answers the exit code. A
 * {@link PuniCallRefused} prints its reason as one `error: ` line and answers 2; a
 * {@link PuniCallDefective}, or a failure `explain` gives a reason for (the app passes the checkout's
 * `explainDefect`, naming a defective repository), one `error: ` line and 1. Anything else
 * propagates, an unexpected failure.
 */
export async function runLeaf<Request, Input, Output>(
  command: PuniLeafCommand<Request, Input, Output>,
  call: (input: Input) => Promise<PuniServiceResult<Output> | { readonly output: Output }>,
  request: Request,
  io: PuniCommandIo,
  explain: (cause: unknown) => string | undefined = () => undefined,
): Promise<PuniCommandExitCode> {
  let output: Output;
  try {
    ({ output } = await call(command.input(request)));
  } catch (cause) {
    if (cause instanceof PuniCallRefused) {
      io.stderr(`error: ${cause.message}\n`);
      return 2;
    }
    const reason = cause instanceof PuniCallDefective ? cause.message : explain(cause);
    if (reason === undefined) throw cause;
    io.stderr(`error: ${reason}\n`);
    return 1;
  }
  return command.print(output, io, request);
}

/** {@link runLeaf} over `service` called directly with `env`, as a group's own tests run a leaf. */
export function runLeafDirectly<Request, Input, Output>(
  command: PuniLeafCommand<Request, Input, Output>,
  service: PuniService<Input, Output>,
  env: PuniServiceCallEnv,
  request: Request,
  io: PuniCommandIo,
  explain?: (cause: unknown) => string | undefined,
): Promise<PuniCommandExitCode> {
  return runLeaf(command, (input) => service.run({ input, env }), request, io, explain);
}
