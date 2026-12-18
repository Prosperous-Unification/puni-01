import {
  type DocEntry,
  type DocPage,
  formatMessage,
  isDocEntryHidden,
  type Message,
} from '@optique/core';
import { readExamples } from './described-command';
import { puniExitCodes } from './exit-codes';
import { leafUsage, optionKey, ownUsage, type PuniLeafUsage, termText } from './help-usage';
import type { PuniHelpView } from './help-view';

/** What a page is rendered from besides Optique's doc page. */
export interface PuniHelpPageFacts {
  readonly programName: string;
  readonly version: string;
  /** One line on what the program is, shown on its root page. */
  readonly description?: string;
  /** The canonical command names from the program to this page. */
  readonly path: readonly string[];
  /** Other names of the command the page is of. */
  readonly aliases: readonly string[];
  /** What the root page calls the commands it lists, such as `role`. */
  readonly rootCommandNoun: string;
}

/** How a page is laid out: its view, colour and the width it wraps to. */
export interface PuniHelpLayout {
  readonly view: PuniHelpView;
  readonly colors: boolean;
  /** Columns of the terminal; undefined does not wrap. */
  readonly width: number | undefined;
}

type Paint = 'heading' | 'option' | 'metavar' | 'command' | 'dim';

const ansi: Readonly<Record<Paint, string>> = {
  heading: '\u001B[1m',
  option: '\u001B[36m',
  metavar: '\u001B[33m',
  command: '\u001B[32m',
  dim: '\u001B[2m',
};
const reset = '\u001B[0m';

/** Keeps a code with its label when a line wraps. */
const noBreakSpace = String.fromCharCode(0xa0);

/** The flags `readInvocation` takes on every command line. */
const globalOptions = [
  { term: '--help', says: 'Show help for puni or for the command before it.' },
  {
    term: '--help-format VIEW',
    says: 'Show help as pretty or compact. Default: pretty on a terminal; compact for agents and pipes. Env: PUNI_HELP.',
  },
  { term: '--version', says: "Print puni's version." },
] as const;

/** A help line's words with their paint; the layout decides whether paint shows. */
type Span = readonly [text: string, paint?: Paint];

interface Row {
  readonly term: readonly Span[];
  readonly says: string;
}

interface Section {
  readonly title: string;
  readonly rows: readonly Row[];
}

function plain(message: Message | undefined): string {
  return message === undefined ? '' : formatMessage(message, { colors: false }).trim();
}

/** Optique quotes values in defaults and choices; a help line shows them bare. */
function bare(message: Message | undefined): string {
  return plain(message).replaceAll('"', '');
}

function entryTerm(entry: DocEntry): readonly Span[] {
  const { term } = entry;
  if (term.type === 'option') {
    return term.metavar === undefined
      ? [[term.names.join(', '), 'option']]
      : [[term.names.join(', '), 'option'], [' '], [term.metavar, 'metavar']];
  }
  if (term.type === 'argument') return [[term.metavar, 'metavar']];
  if (term.type === 'command') return [[term.name, 'command']];
  return [[termText(term)]];
}

function spanText(spans: readonly Span[]): string {
  return spans.map(([text]) => text).join('');
}

/** What an entry's description leaves out: required, repeatable, its default and choices. */
function entryNotes(entry: DocEntry, usage: PuniLeafUsage, view: PuniHelpView): string[] {
  const notes: string[] = [];
  const key = entry.term.type === 'option' ? optionKey(entry.term) : undefined;
  if (key !== undefined && usage.required.has(key)) notes.push('required');
  if (key !== undefined && usage.repeatable.has(key)) notes.push('repeatable');
  const fallback = bare(entry.default);
  if (fallback !== '') notes.push(`default: ${fallback}`);
  const choices = bare(entry.choices);
  if (choices !== '') {
    notes.push(`one of: ${view === 'compact' ? choices.replaceAll(', ', '|') : choices}`);
  }
  return notes;
}

function capitalised(note: string): string {
  return `${note.charAt(0).toUpperCase()}${note.slice(1)}.`;
}

function entryRow(entry: DocEntry, usage: PuniLeafUsage, view: PuniHelpView): Row {
  const description = plain(entry.description);
  const notes = entryNotes(entry, usage, view);
  const says =
    view === 'compact'
      ? [description, notes.length === 0 ? '' : `(${notes.join('; ')})`]
      : [description, ...notes.map(capitalised)];
  return { term: entryTerm(entry), says: says.filter((part) => part !== '').join(' ') };
}

function commandRows(entries: readonly DocEntry[], view: PuniHelpView): Row[] {
  const width = Math.max(0, ...entries.map((entry) => spanText(entryTerm(entry)).length));
  return entries.map((entry) => {
    const term = entry.term;
    const aliases = term.type === 'command' ? (term.aliases ?? []) : [];
    const name = spanText(entryTerm(entry));
    const named: Span[] = [
      [aliases.length === 0 || view === 'compact' ? name : name.padEnd(width), 'command'],
    ];
    if (aliases.length > 0) {
      named.push(
        view === 'compact' ? [` (${aliases.join(', ')})`] : [`  ${aliases.join(', ')}`, 'dim'],
      );
    }
    return { term: named, says: plain(entry.description) };
  });
}

function pageSections(
  page: DocPage,
  usage: PuniLeafUsage,
  view: PuniHelpView,
  commandsTitle: string,
): Section[] {
  const sections: Section[] = [];
  const add = (title: string, rows: readonly Row[]): void => {
    if (rows.length === 0) return;
    const same = sections.find((section) => section.title === title);
    if (same === undefined) sections.push({ title, rows: [...rows] });
    else sections.splice(sections.indexOf(same), 1, { title, rows: [...same.rows, ...rows] });
  };
  for (const section of page.sections) {
    const entries = section.entries.filter((entry) => !isDocEntryHidden(entry));
    const commands = entries.filter((entry) => entry.term.type === 'command');
    const arguments_ = entries.filter((entry) => entry.term.type === 'argument');
    const others = entries.filter(
      (entry) => entry.term.type !== 'command' && entry.term.type !== 'argument',
    );
    add(commandsTitle, commandRows(commands, view));
    add(
      'Arguments',
      arguments_.map((entry) => entryRow(entry, usage, view)),
    );
    add(
      section.title ?? 'Options',
      others.map((entry) => entryRow(entry, usage, view)),
    );
  }
  return sections;
}

function paint(spans: readonly Span[], colors: boolean): string {
  return spans
    .map(([text, kind]) => (colors && kind !== undefined ? `${ansi[kind]}${text}${reset}` : text))
    .join('');
}

/** `text` broken at spaces into lines of at most `width` columns; a longer word stands alone. */
function wrap(text: string, width: number | undefined): string[] {
  if (width === undefined || width < 20) return [text];
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(' ')) {
    if (line !== '' && line.length + 1 + word.length > width) {
      lines.push(line);
      line = word;
    } else line = line === '' ? word : `${line} ${word}`;
  }
  if (line !== '') lines.push(line);
  return lines;
}

function exitTopic(programName: string): string {
  return `${programName} help exit-codes`;
}

/** The metavar and the section title of the commands a page lists. */
function commandNoun(facts: PuniHelpPageFacts): {
  readonly metavar: string;
  readonly title: string;
} {
  const noun = facts.path.length === 0 ? facts.rootCommandNoun : 'command';
  return { metavar: noun.toUpperCase(), title: `${noun.charAt(0).toUpperCase()}${noun.slice(1)}s` };
}

function exitSummary(view: PuniHelpView, programName: string): string {
  const codes = Object.values(puniExitCodes).map(
    ({ code, short }) => `${String(code)}${noBreakSpace}${short.replaceAll(' ', noBreakSpace)}`,
  );
  return view === 'compact'
    ? `exit: ${codes.join(', ')} (${exitTopic(programName)})`
    : `Exit codes: ${codes.join(' · ')}. All: ${exitTopic(programName)}`;
}

function renderPretty(
  facts: PuniHelpPageFacts,
  page: DocPage,
  usage: PuniLeafUsage,
  sections: readonly Section[],
  layout: PuniHelpLayout,
): string {
  const { colors, width } = layout;
  const out: string[] = [];
  const dim = (text: string): string => paint([[text, 'dim']], colors);
  const named = [facts.programName, ...facts.path].join(' ');
  const isRoot = facts.path.length === 0;
  const about = isRoot ? (facts.description ?? '') : plain(page.brief);
  const title = isRoot ? `${named} ${facts.version}` : named;
  const alias = facts.aliases.length === 0 ? '' : `   ${dim(`Alias: ${facts.aliases.join(', ')}`)}`;
  out.push(
    `${paint([[title, 'heading']], colors)}${about === '' ? '' : ` ${dim('—')} ${about}`}${alias}`,
  );
  out.push('', paint([['Usage', 'heading']], colors), `  ${usage.line}`);
  const description = plain(page.description);
  if (description !== '') {
    out.push('');
    for (const paragraph of description.split('\n')) {
      out.push(
        ...wrap(paragraph, width === undefined ? undefined : width - 2).map((line) => `  ${line}`),
      );
    }
  }
  const termWidth = Math.min(
    28,
    Math.max(
      0,
      ...sections.flatMap((section) => section.rows.map((row) => spanText(row.term).length)),
      ...(isRoot ? globalOptions.map((option) => option.term.length) : []),
    ),
  );
  const rowLines = (term: string, painted: string, says: string): string[] => {
    const gap = termWidth + 4;
    const lines = wrap(says, width === undefined ? undefined : width - gap);
    const head =
      term.length > termWidth
        ? [`  ${painted}`, ...lines.map((line) => `${' '.repeat(gap)}${line}`)]
        : lines.map((line, index) =>
            index === 0
              ? `  ${painted}${' '.repeat(termWidth - term.length + 2)}${line}`
              : `${' '.repeat(gap)}${line}`,
          );
    return head.length === 0 ? [`  ${painted}`] : head;
  };
  for (const section of sections) {
    out.push('', paint([[section.title, 'heading']], colors));
    for (const row of section.rows) {
      out.push(...rowLines(spanText(row.term), paint(row.term, colors), row.says));
    }
  }
  const examples = readExamples(page.footer);
  if (examples.length > 0) out.push('', paint([['Examples', 'heading']], colors));
  for (const { line, says } of examples) {
    out.push(
      `  ${dim('$')} ${line}`,
      ...wrap(says, width === undefined ? undefined : width - 6).map(
        (part) => `      ${dim(part)}`,
      ),
    );
  }
  out.push('', paint([['Global options', 'heading']], colors));
  if (isRoot) {
    for (const option of globalOptions) {
      const [name, metavar] = option.term.split(' ');
      const spans: Span[] =
        metavar === undefined
          ? [[name ?? '', 'option']]
          : [[name ?? '', 'option'], [' '], [metavar, 'metavar']];
      out.push(...rowLines(option.term, paint(spans, colors), option.says));
    }
  } else {
    out.push(
      `  ${paint([['--help', 'option'], ['  '], ['--help-format', 'option'], [' '], ['VIEW', 'metavar'], ['  '], ['--version', 'option']], colors)}   ${dim(`See ${facts.programName} --help.`)}`,
    );
  }
  out.push('');
  const { metavar, title: listTitle } = commandNoun(facts);
  if (sections.some((section) => section.title === listTitle)) {
    out.push(`${dim('Next:')} ${named} ${metavar} --help`);
  }
  out.push(...wrap(exitSummary('pretty', facts.programName), width).map(dim));
  return `${out.join('\n')}\n`;
}

function renderCompact(
  facts: PuniHelpPageFacts,
  page: DocPage,
  usage: PuniLeafUsage,
  sections: readonly Section[],
): string {
  const out: string[] = [];
  const named = [facts.programName, ...facts.path].join(' ');
  const isRoot = facts.path.length === 0;
  const alias = facts.aliases.length === 0 ? '' : `  (alias: ${facts.aliases.join(', ')})`;
  out.push(`usage: ${usage.line}${alias}`);
  const about = [
    isRoot ? (facts.description ?? '') : plain(page.brief),
    plain(page.description).replaceAll('\n', ' '),
  ]
    .filter((part) => part !== '')
    .join(' ');
  if (about !== '') out.push(about);
  for (const section of sections) {
    const listed = section.title === commandNoun(facts).title;
    if (listed) out.push(`${section.title.toLowerCase()}:`);
    for (const row of section.rows) {
      const line = `${spanText(row.term)}  ${row.says}`.trimEnd();
      out.push(listed ? `  ${line}` : line);
    }
  }
  const { metavar, title: listTitle } = commandNoun(facts);
  const hasCommands = sections.some((section) => section.title === listTitle);
  const examples = readExamples(page.footer);
  if (examples.length > 0) out.push(`e.g. ${examples.map(({ line }) => line).join(' | ')}`);
  out.push(
    isRoot
      ? 'global: --help; --help-format pretty|compact (env PUNI_HELP); --version'
      : 'global: --help, --help-format pretty|compact, --version',
  );
  if (hasCommands) out.push(`more: ${named} ${metavar} --help`);
  out.push(exitSummary('compact', facts.programName));
  return `${out.join('\n')}\n`;
}

/**
 * One help page in the layout's view. A page with subcommands lists only the commands one level
 * down; a leaf page shows its own usage line, every argument and option with its description,
 * whether it is required or repeatable, its default and choices, then the global options and the
 * exit codes in one line.
 */
export function renderHelpPage(
  page: DocPage,
  facts: PuniHelpPageFacts,
  layout: PuniHelpLayout,
): string {
  const isRoot = facts.path.length === 0;
  const named = [facts.programName, ...facts.path].join(' ');
  const hasCommands = page.sections.some((section) =>
    section.entries.some((entry) => entry.term.type === 'command' && !isDocEntryHidden(entry)),
  );
  const usage = hasCommands
    ? {
        line: `${named} ${isRoot && facts.rootCommandNoun !== 'command' ? `${commandNoun(facts).metavar} COMMAND` : 'COMMAND'} [options]`,
        required: new Set<string>(),
        repeatable: new Set<string>(),
      }
    : leafUsage(named, ownUsage(page.usage, isRoot ? [] : facts.path));
  const sections = pageSections(page, usage, layout.view, commandNoun(facts).title);
  return layout.view === 'compact'
    ? renderCompact(facts, page, usage, sections)
    : renderPretty(facts, page, usage, sections, layout);
}

/** The help topic exit-codes: every exit code with what it means. */
export function renderExitCodes(programName: string, layout: PuniHelpLayout): string {
  const codes = Object.values(puniExitCodes);
  if (layout.view === 'compact') {
    return `exit codes:\n${codes.map(({ code, means }) => `  ${String(code)}  ${means}`).join('\n')}\n`;
  }
  const dim = (text: string): string => paint([[text, 'dim']], layout.colors);
  const lines = codes.map(
    ({ code, means }) =>
      `  ${paint([[String(code).padStart(3), 'command']], layout.colors)}  ${means}`,
  );
  return `${paint([['Exit codes', 'heading']], layout.colors)}  ${dim(`— the same for every ${programName} command`)}\n\n${lines.join('\n')}\n`;
}
