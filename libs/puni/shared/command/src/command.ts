import type { PuniCommandSignature } from '@puni-monorepo/shared-service';
/** What a command may touch outside its request. */
export interface PuniCommandIo {
  /**
   * The directory the command line was run from. A command's work reads its call's env instead,
   * whose workspace root `runPuni` makes this directory.
   */
  readonly cwd: string;
  stdout(text: string): void;
  stderr(text: string): void;
}

/**
 * The exit code of a command: 0 success, 1 a judgement failed or the repository is defective, 2
 * the command line is refused or names something the repository does not have; 3, an unexpected
 * failure, is never a command's own ({@link unexpectedFailureExitCode}). A pass-through command
 * that has started the command it passes through returns that command's own exit code, 0 to
 * 255, unchanged; so the type is every exit code a process can have.
 */
export type PuniCommandExitCode = number;

/** The exit code of an unexpected failure, which is reported and never a command's own. */
export const unexpectedFailureExitCode = 3;

/**
 * How the command line runs one command: `input` turns its parsed request into its service's input,
 * and `print` writes the service's output through `io` and answers the exit code, 0 unless the
 * output is a failed judgement (1) or a pass-through command's own code. The service itself runs
 * between the two, in a call `runPuni` opens; its refusals and defects are printed there.
 */
export interface PuniCommandBinding<Request, Input, Output> {
  input(request: Request): Input;
  print(output: Output, io: PuniCommandIo, request: Request): PuniCommandExitCode;
}

/** The command bindings of a group's commands, by command path, each typed from its {@link PuniCommandSignature}. */
export type PuniCommandBindingTable<
  Signatures extends { readonly [Path in keyof Signatures]: PuniCommandSignature },
> = {
  readonly [Path in keyof Signatures]: PuniCommandBinding<
    Signatures[Path]['request'],
    Signatures[Path]['input'],
    Signatures[Path]['output']
  >;
};
