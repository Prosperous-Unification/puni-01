import { explainDefect } from '@puni-monorepo/shared-checkout';
import {
  CallDefective,
  CallRefused,
  type Env,
  type Service,
  type ServiceResult,
} from '@puni-monorepo/shared-service';
import type { Command, CommandExitCode, Io } from './command';

/**
 * Runs one leaf from the command line: `command` turns `request` into its service's input,
 * `call` runs the service, and `command` prints its output and answers the exit code. A
 * {@link CallRefused} prints its reason as one `error: ` line and answers 2; a
 * {@link CallDefective}, or a failure the checkout explains as a defect of the repository, one
 * `error: ` line and 1. Anything else propagates, an unexpected failure.
 */
export async function runLeaf<Request, Input, Output>(
  command: Command<Request, Input, Output>,
  call: (input: Input) => Promise<ServiceResult<Output> | { readonly output: Output }>,
  request: Request,
  io: Io,
): Promise<CommandExitCode> {
  let output: Output;
  try {
    ({ output } = await call(command.input(request)));
  } catch (cause) {
    if (cause instanceof CallRefused) {
      io.stderr(`error: ${cause.message}\n`);
      return 2;
    }
    const reason = cause instanceof CallDefective ? cause.message : explainDefect(cause);
    if (reason === undefined) throw cause;
    io.stderr(`error: ${reason}\n`);
    return 1;
  }
  return command.print(output, io, request);
}

/** {@link runLeaf} over `service` called directly with `env`, as a group's own tests run a leaf. */
export function runLeafDirectly<Request, Input, Output>(
  command: Command<Request, Input, Output>,
  service: Service<Input, Output>,
  env: Env,
  request: Request,
  io: Io,
): Promise<CommandExitCode> {
  return runLeaf(command, (input) => service.run({ input, env }), request, io);
}
