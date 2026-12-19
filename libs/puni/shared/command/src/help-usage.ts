import { formatUsageTerm, type Usage, type UsageTerm } from '@optique/core';

/** Of a leaf page's own usage: its line, and which options are required or repeatable. */
export interface PuniLeafUsage {
  readonly line: string;
  readonly required: ReadonlySet<string>;
  readonly repeatable: ReadonlySet<string>;
}

/** The terms a usage term holds: its branches, or its one list of terms, or none. */
function branchesOf(term: UsageTerm): readonly Usage[] {
  switch (term.type) {
    case 'exclusive':
      return term.terms;
    case 'optional':
    case 'multiple':
    case 'sequence':
      return [term.terms];
    case 'argument':
    case 'option':
    case 'command':
    case 'literal':
    case 'passthrough':
    case 'ellipsis':
      return [];
  }
}

/**
 * The terms after the command `name`, wherever it stands in `usage`: Optique gives a subcommand's
 * page the usage of the whole command it sits in, and this cuts the subcommand's own out of it.
 */
function usageAfter(usage: Usage, name: string): Usage | undefined {
  for (const [index, term] of usage.entries()) {
    if (term.type === 'command' && term.name === name) return usage.slice(index + 1);
    for (const branch of branchesOf(term)) {
      const found = usageAfter(branch, name);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

/** The usage of the command `path` leads to, out of the usage of the page it is on. */
export function ownUsage(usage: Usage | undefined, path: readonly string[]): Usage | undefined {
  let at = usage;
  for (const name of path) at = at === undefined ? undefined : usageAfter(at, name);
  return at;
}

/** How an option is known on a help page: all its names. */
export function optionKey(term: Extract<UsageTerm, { type: 'option' }>): string {
  return term.names.join(', ');
}

export function termText(term: UsageTerm): string {
  return formatUsageTerm(term, { colors: false });
}

function onlyArguments(usage: Usage): boolean {
  return usage.every(
    (term) => term.type === 'argument' || (term.type === 'sequence' && onlyArguments(term.terms)),
  );
}

function markOptions(terms: Usage, into: Set<string>): void {
  for (const term of terms) {
    if (term.type === 'option') into.add(optionKey(term));
    for (const branch of branchesOf(term)) markOptions(branch, into);
  }
}

/**
 * The usage line of a leaf: its required terms and optional arguments in Optique's order, and the
 * other options as one `[options]`, each described in its own entry on the page.
 */
export function leafUsage(prefix: string, usage: Usage | undefined): PuniLeafUsage {
  const required = new Set<string>();
  const repeatable = new Set<string>();
  const shown: string[] = [];
  const collapsed = { any: false };
  const visit = (terms: Usage): void => {
    for (const term of terms) {
      switch (term.type) {
        case 'option':
          required.add(optionKey(term));
          shown.push(termText(term));
          break;
        case 'optional':
          if (onlyArguments(term.terms)) shown.push(termText(term));
          else collapsed.any = true;
          break;
        case 'multiple':
          markOptions(term.terms, repeatable);
          if (term.min > 0) {
            markOptions(term.terms, required);
            shown.push(termText(term));
          } else if (onlyArguments(term.terms)) shown.push(termText(term));
          else collapsed.any = true;
          break;
        case 'sequence':
          visit(term.terms);
          break;
        case 'argument':
        case 'command':
        case 'exclusive':
        case 'literal':
        case 'passthrough':
        case 'ellipsis':
          shown.push(termText(term));
          break;
      }
    }
  };
  if (usage !== undefined) visit(usage);
  if (collapsed.any) shown.push('[options]');
  return { line: [prefix, ...shown].join(' '), required, repeatable };
}
