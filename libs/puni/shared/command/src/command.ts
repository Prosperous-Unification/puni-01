import type { PuniCommandSignature } from '@puni-monorepo/shared-service';
export interface PuniCommandIo {
  readonly cwd: string;
  stdout(text: string): void;
  stderr(text: string): void;
}

/** 0 done, 1 failed judgement or defect, 2 refused, never 3; a pass-through answers its child's code. */
export type PuniCommandExitCode = number;

export const unexpectedFailureExitCode = 3;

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
