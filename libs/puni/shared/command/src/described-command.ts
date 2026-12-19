import {
  command,
  formatMessage,
  lineBreak,
  type Message,
  type Mode,
  type Parser,
  text,
} from '@optique/core';

/** One example of a command: the line to type, and what it does. */
export interface PuniCommandExample {
  readonly line: string;
  readonly says: string;
}

/** What a command's help page says of it beyond its options. */
export interface PuniCommandHelp {
  /** One line on what the command does; listed on its parent's page. */
  readonly brief: Message;
  /** What the command does and when to use it, shown under its usage line. */
  readonly description?: Message;
  /** Lines to type, each with what it does. */
  readonly examples?: readonly PuniCommandExample[];
  readonly aliases?: readonly [string, ...string[]];
}

const prompt = '$ ';
const saysIndent = '  ';

/**
 * Optique's commands take no examples, so they ride in the command's footer, which reaches its
 * help page: each example a line `$ LINE` and a line `  SAYS`. {@link readExamples} reads them back.
 */
function examplesFooter(examples: readonly PuniCommandExample[]): Message {
  return examples.flatMap(({ line, says }, index) => [
    ...(index === 0 ? [] : [lineBreak()]),
    text(`${prompt}${line}`),
    lineBreak(),
    text(`${saysIndent}${says}`),
  ]);
}

/** The examples a help page's footer carries, in the form {@link describedCommand} writes. */
export function readExamples(footer: Message | undefined): PuniCommandExample[] {
  if (footer === undefined) return [];
  const lines = formatMessage(footer, { colors: false }).split('\n');
  const examples: PuniCommandExample[] = [];
  for (const [index, line] of lines.entries()) {
    if (!line.startsWith(prompt)) continue;
    const says = lines[index + 1] ?? '';
    examples.push({
      line: line.slice(prompt.length),
      says: says.startsWith(saysIndent) ? says.slice(saysIndent.length) : '',
    });
  }
  return examples;
}

/** Optique's `command`, declared with its brief, description, examples and aliases. */
export function describedCommand<M extends Mode, Value, State>(
  name: string,
  parser: Parser<M, Value, State>,
  help: PuniCommandHelp,
) {
  return command(name, parser, {
    brief: help.brief,
    ...(help.description === undefined ? {} : { description: help.description }),
    ...(help.examples === undefined || help.examples.length === 0
      ? {}
      : { footer: examplesFooter(help.examples) }),
    ...(help.aliases === undefined ? {} : { aliases: help.aliases }),
  });
}
