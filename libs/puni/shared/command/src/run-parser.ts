import { run } from '@optique/run';
import { PuniHelpNotPrinted, PuniInvocationPrinted, PuniUsageRefused } from './failures';
import type { PuniCliProgram } from './program';

export type PuniCliInvocation<Value> =
  { readonly kind: 'command'; readonly command: Value } | { readonly kind: 'printed' };

function readReason(errorText: string): string {
  const marker = errorText.lastIndexOf('Error: ');
  const reason = marker < 0 ? errorText : errorText.slice(marker + 'Error: '.length);
  const helpStart = reason.indexOf('\nUsage:');
  return (helpStart < 0 ? reason : reason.slice(0, helpStart))
    .split(/\s+/u)
    .join(' ')
    .replace(/ (?=[.,]$)/u, '')
    .trim();
}

export function readInvocation<Value>(
  program: PuniCliProgram<Value>,
  args: readonly string[],
  stdout: (text: string) => void,
): PuniCliInvocation<Value> {
  let errorText = '';
  try {
    const parsed = run(program.parser, {
      programName: program.name,
      args: args.length === 0 ? ['--help'] : args,
      stdout,
      stderr: (chunk) => {
        errorText += chunk;
      },
      onExit: (code) => {
        throw code === 0
          ? new PuniInvocationPrinted()
          : new PuniUsageRefused({ details: { reason: readReason(errorText) } });
      },
      colors: false,
      maxWidth: 100,
      aboveError: 'none',
      help: 'both',
      version: { value: program.version, option: true },
      completion: 'command',
      ...(program.footer === undefined ? {} : { footer: program.footer }),
    });
    return { kind: 'command', command: parsed };
  } catch (cause) {
    if (cause instanceof PuniInvocationPrinted) return { kind: 'printed' };
    throw cause;
  }
}

export function printHelp<Value>(
  program: PuniCliProgram<Value>,
  path: readonly string[],
  stdout: (text: string) => void,
): void {
  const invocation = readInvocation(program, [...path, '--help'], stdout);
  if (invocation.kind !== 'printed') {
    throw new PuniHelpNotPrinted({ details: { path: path.join(' ') } });
  }
}
