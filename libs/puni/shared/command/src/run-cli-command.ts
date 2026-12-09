import { corj, describeCause } from '@puni-monorepo/shared-failures';
import {
  PuniServiceCallDefective,
  PuniServiceCallRefused,
  type PuniServiceCallEnv,
  type PuniService,
  type PuniServiceCallResult,
} from '@puni-monorepo/shared-service';
import type { PuniCommandBinding, PuniCommandExitCode, PuniCommandIo } from './command';
import { puniExitCodes } from './exit-codes';

/**
 * A refusal exits `refused`, a defect or an explained failure exits with `codeOf` it (`failed`
 * unless the failure has a code of its own); anything else is thrown on, to crash.
 */
export async function runCliCommand<Request, Input, Output>(
  command: PuniCommandBinding<Request, Input, Output>,
  call: (input: Input) => Promise<PuniServiceCallResult<Output> | { readonly output: Output }>,
  request: Request,
  io: PuniCommandIo,
  explain: (cause: unknown) => string | undefined = () => undefined,
  codeOf: (cause: unknown) => PuniCommandExitCode = () => puniExitCodes.failed.code,
): Promise<PuniCommandExitCode> {
  let output: Output;
  try {
    ({ output } = await call(command.input(request)));
  } catch (cause) {
    if (cause instanceof PuniServiceCallRefused) {
      io.stderr(`error: ${describeCause(cause)}\n`);
      return puniExitCodes.refused.code;
    }
    const reason =
      cause instanceof PuniServiceCallDefective ? describeCause(cause) : explain(cause);
    if (reason === undefined) throw cause;
    io.stderr(`error: ${corj.scrubText(reason)}\n`);
    return codeOf(cause);
  }
  return command.print(output, io, request);
}

export function runCliCommandDirectly<Request, Input, Output>(
  command: PuniCommandBinding<Request, Input, Output>,
  service: PuniService<Input, Output>,
  env: PuniServiceCallEnv,
  request: Request,
  io: PuniCommandIo,
  explain?: (cause: unknown) => string | undefined,
): Promise<PuniCommandExitCode> {
  return runCliCommand(command, (input) => service.run({ input, env }), request, io, explain);
}
