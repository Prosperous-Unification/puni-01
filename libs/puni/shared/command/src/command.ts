import type { PuniHelpDisplay } from './help-view';
import type { PuniCommandSignature } from '@puni-monorepo/shared-service';
import { puniExitCodes } from './exit-codes';
export interface PuniCommandIo {
  readonly cwd: string;
  /** Where help goes, which picks its view; absent, help is printed as to a pipe. */
  readonly helpDisplay?: PuniHelpDisplay;
  stdout(text: string): void;
  stderr(text: string): void;
}

/** A code of {@link puniExitCodes}, never `crashed`; a pass-through answers its child's code. */
export type PuniCommandExitCode = number;

export const unexpectedFailureExitCode = puniExitCodes.crashed.code;

export interface PuniCommandBinding<Request, Input, Output> {
  input(request: Request): Input;
  print(output: Output, io: PuniCommandIo, request: Request): PuniCommandExitCode;
}

/** Command signatures whose requests each name their own path as their kind; any other kind does not compile. */
export type PuniPathKindSignatures<Signatures> = {
  readonly [Path in keyof Signatures]: PuniCommandSignature & {
    readonly request: { readonly kind: Path };
  };
};

export type PuniCommandBindingTable<Signatures extends PuniPathKindSignatures<Signatures>> = {
  readonly [Path in keyof Signatures]: PuniCommandBinding<
    Signatures[Path]['request'],
    Signatures[Path]['input'],
    Signatures[Path]['output']
  >;
};
