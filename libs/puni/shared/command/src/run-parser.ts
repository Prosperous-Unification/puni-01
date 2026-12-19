import { type DocPage, getDocPageSync, isDocEntryHidden } from '@optique/core';
import { run } from '@optique/run';
import { PuniInvocationPrinted, PuniUsageRefused } from './failures';
import { type PuniHelpLayout, renderExitCodes, renderHelpPage } from './help-page';
import { chooseHelpView, plainDisplay, type PuniHelpDisplay, usesColor } from './help-view';
import type { PuniCliProgram } from './program';

/** A parsed command, with the view `--help-format` named for a help page it may print, or a printed answer. */
export type PuniCliInvocation<Value> =
  | { readonly kind: 'command'; readonly command: Value; readonly helpFormat?: string }
  | { readonly kind: 'printed' };

const helpFormatFlag = '--help-format';

/** A command line with the global `--help-format VIEW` taken out, and the view it named. */
interface PuniCommandLine {
  readonly args: readonly string[];
  readonly helpFormat: string | undefined;
}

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

/**
 * Takes `--help-format VIEW` and `--help-format=VIEW` out wherever they stand before `--`.
 *
 * @throws PuniUsageRefused when `--help-format` ends the line with no view.
 */
function takeHelpFormat(args: readonly string[]): PuniCommandLine {
  const kept: string[] = [];
  let helpFormat: string | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] ?? '';
    if (arg === '--') {
      kept.push(...args.slice(index));
      break;
    }
    if (arg === helpFormatFlag) {
      helpFormat = args[index + 1];
      if (helpFormat === undefined) {
        throw new PuniUsageRefused({
          details: { reason: `${helpFormatFlag} needs a view: pretty or compact` },
        });
      }
      index += 1;
    } else if (arg.startsWith(`${helpFormatFlag}=`)) {
      helpFormat = arg.slice(helpFormatFlag.length + 1);
    } else kept.push(arg);
  }
  return { args: kept, helpFormat };
}

function pageOf<Value>(program: PuniCliProgram<Value>, path: readonly string[]): DocPage {
  const page = getDocPageSync(program.parser, [...path]);
  if (page === undefined) {
    throw new PuniUsageRefused({
      details: { reason: `${[program.name, ...path].join(' ')} has no help page` },
    });
  }
  return page;
}

function commandEntries(page: DocPage) {
  return page.sections
    .flatMap((section) => section.entries)
    .filter((entry) => entry.term.type === 'command' && !isDocEntryHidden(entry));
}

/** The command of `page` that `word` names, by its name or an alias, with its aliases. */
function commandNamed(
  page: DocPage,
  word: string,
): { readonly name: string; readonly aliases: readonly string[] } | undefined {
  for (const { term } of commandEntries(page)) {
    if (term.type !== 'command') continue;
    const aliases = term.aliases ?? [];
    if (term.name === word || aliases.includes(word)) return { name: term.name, aliases };
  }
  return undefined;
}

/** The page some words lead to: its canonical path and the aliases of its last command. */
interface PuniHelpTarget {
  readonly path: readonly string[];
  readonly aliases: readonly string[];
  readonly page: DocPage;
}

/**
 * Follows `words` down the command tree while each names a command; stops at the first option,
 * and at the first other word on a page with no subcommands.
 *
 * @throws PuniUsageRefused when a word names no command of a page that has commands.
 */
function helpTarget<Value>(
  program: PuniCliProgram<Value>,
  words: readonly string[],
): PuniHelpTarget {
  let target: PuniHelpTarget = { path: [], aliases: [], page: pageOf(program, []) };
  for (const word of words) {
    if (word.startsWith('-')) break;
    const named = commandNamed(target.page, word);
    if (named === undefined) {
      if (commandEntries(target.page).length === 0) break;
      const at = [program.name, ...target.path];
      throw new PuniUsageRefused({
        details: {
          reason: `${at.join(' ')} has no command ${word}; run ${[...at, '--help'].join(' ')}`,
        },
      });
    }
    const path = [...target.path, named.name];
    target = { path, aliases: named.aliases, page: pageOf(program, path) };
  }
  return target;
}

function layoutOf(display: PuniHelpDisplay, helpFormat: string | undefined): PuniHelpLayout {
  const view = chooseHelpView(display, helpFormat);
  return {
    view,
    colors: usesColor(display, view),
    width: view === 'pretty' ? (display.columns ?? 100) : undefined,
  };
}

function printPage<Value>(
  program: PuniCliProgram<Value>,
  target: PuniHelpTarget,
  layout: PuniHelpLayout,
  stdout: (text: string) => void,
): void {
  const facts = {
    programName: program.name,
    version: program.version,
    path: target.path,
    aliases: target.aliases,
    rootCommandNoun: program.rootCommandNoun ?? 'command',
  };
  stdout(
    renderHelpPage(
      target.page,
      program.description === undefined ? facts : { ...facts, description: program.description },
      layout,
    ),
  );
}

/**
 * The words a line asks help of, or undefined when it asks none: no words, `help [COMMAND...]`,
 * or words then `--help` before any `--`.
 */
function helpWords(args: readonly string[]): readonly string[] | undefined {
  if (args.length === 0) return [];
  if (args[0] === 'help') return args.slice(1);
  const end = args.indexOf('--');
  const before = end < 0 ? args : args.slice(0, end);
  const at = before.indexOf('--help');
  return at < 0 ? undefined : before.slice(0, at);
}

/**
 * Prints help or the version, or parses the line into a command. Help comes from puni's own
 * renderer in the view {@link chooseHelpView} picks for `display`; `--help-format VIEW` may stand
 * anywhere before `--`, and a parsed command carries it for the help page it may ask for.
 *
 * @throws PuniUsageRefused for a refused line, help asked of an unknown command, or an unknown view.
 */
export function readInvocation<Value>(
  program: PuniCliProgram<Value>,
  args: readonly string[],
  stdout: (text: string) => void,
  display: PuniHelpDisplay = plainDisplay,
): PuniCliInvocation<Value> {
  const line = takeHelpFormat(args);
  const asked = helpWords(line.args);
  if (asked !== undefined) {
    if (line.args[0] === 'help' && asked.length === 1 && asked[0] === 'exit-codes') {
      stdout(renderExitCodes(program.name, layoutOf(display, line.helpFormat)));
    } else {
      printPage(program, helpTarget(program, asked), layoutOf(display, line.helpFormat), stdout);
    }
    return { kind: 'printed' };
  }
  let errorText = '';
  try {
    const parsed = run(program.parser, {
      programName: program.name,
      args: [...line.args],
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
      version: { value: program.version, option: true },
      completion: 'command',
    });
    return line.helpFormat === undefined
      ? { kind: 'command', command: parsed }
      : { kind: 'command', command: parsed, helpFormat: line.helpFormat };
  } catch (cause) {
    if (cause instanceof PuniInvocationPrinted) return { kind: 'printed' };
    throw cause;
  }
}

/**
 * The help page of `path`, as `--help` after it prints it.
 *
 * @throws PuniUsageRefused when `helpFormat` names no view.
 */
export function printHelp<Value>(
  program: PuniCliProgram<Value>,
  path: readonly string[],
  stdout: (text: string) => void,
  display: PuniHelpDisplay = plainDisplay,
  helpFormat?: string,
): void {
  printPage(program, helpTarget(program, path), layoutOf(display, helpFormat), stdout);
}
