import type { PuniBackedPrinciple } from './contract';

/**
 * The principles AGENTS.md states under its rules section, by id and in its order. The text tells
 * an agent before it writes; the checks that back each principle catch what it wrote anyway.
 */
export const principles = {
  state: 'State, not history',
  'one-home': 'One home for every fact',
  'fail-loudly': 'Fail loudly',
  'typescript-bun': 'TypeScript on Bun',
} as const;

type PuniPrincipleId = keyof typeof principles;

/**
 * What a check backs: a principle; `public`, the line of AGENTS.md that every commit here is
 * public; or `shape`, the layout and entry files puni requires, which no instruction states.
 */
export type PuniCheckBacking = PuniPrincipleId | 'public' | 'shape';

/** What each repository rule backs, by rule id. A test holds it to the rule set both ways. */
export const ruleBacking: Readonly<Record<string, PuniCheckBacking>> = {
  'agents.exists': 'shape',
  'agents.headings': 'shape',
  'agents.index': 'shape',
  'agents.records': 'shape',
  'agents.rules': 'shape',
  'agents.words': 'shape',
  'changes.docs': 'one-home',
  'ci.gate': 'shape',
  'claude.symlink': 'one-home',
  'code.bun': 'typescript-bun',
  'code.header': 'one-home',
  'docs.commands': 'one-home',
  'docs.comment-links': 'one-home',
  'docs.paths': 'one-home',
  'docs.references': 'one-home',
  'docs.spans': 'one-home',
  'docs.symbols': 'one-home',
  'docs.type': 'state',
  'docs.words': 'one-home',
  'entries.kind': 'one-home',
  'glossary.entries': 'one-home',
  'glossary.words': 'one-home',
  'glossary.wording': 'one-home',
  'history.date': 'state',
  'history.records': 'one-home',
  'index.leftover': 'state',
  'index.purpose': 'shape',
  'index.read-first': 'shape',
  'index.read-when': 'shape',
  'index.scope': 'shape',
  'index.words': 'shape',
  'links.resolve': 'one-home',
  'project.targets': 'shape',
  'readme.exists': 'shape',
  'readme.words': 'shape',
  'records.agents-kinds': 'shape',
  'records.build-report': 'shape',
  'records.data': 'fail-loudly',
  'records.front-matter': 'shape',
  'records.idea': 'shape',
  'records.idea-due': 'shape',
  'records.layout': 'state',
  'records.lifecycle': 'state',
  'records.name': 'shape',
  'records.plan': 'fail-loudly',
  'records.points': 'fail-loudly',
  'records.review': 'shape',
  'records.supersession': 'state',
  'secrets.addresses': 'public',
  'secrets.plaintext': 'public',
  'sources.read': 'fail-loudly',
  'workflows.valid': 'fail-loudly',
};

/** By ESLint rule id; the lint test holds each to eslint.config.js. */
export const lintRuleBacking: Readonly<Record<string, PuniCheckBacking>> = {
  '@typescript-eslint/only-throw-error': 'fail-loudly',
  '@typescript-eslint/switch-exhaustiveness-check': 'fail-loudly',
  'puni/caught-through-failures': 'fail-loudly',
  'puni/exit-code-from-table': 'one-home',
  'puni/failure-library-imports': 'fail-loudly',
  'puni/named-failure': 'fail-loudly',
  'puni/no-swallowed-failure': 'fail-loudly',
  'puni/scrubbed-writes': 'fail-loudly',
};

const backingTitles: Readonly<Record<Exclude<PuniCheckBacking, PuniPrincipleId>, string>> = {
  public: 'Every commit, commit message and pull request here is public',
  shape: 'The layout and entry files puni requires',
};

/** Each principle in AGENTS.md's order, then `public` and `shape`, with the rules backing each. */
export function listBackedPrinciples(): readonly PuniBackedPrinciple[] {
  const titles: Readonly<Record<PuniCheckBacking, string>> = { ...principles, ...backingTitles };
  const isBacking = (id: string): id is PuniCheckBacking => id in titles;
  return Object.keys(titles)
    .filter(isBacking)
    .map((id) => ({
      id,
      title: titles[id],
      rules: Object.keys(ruleBacking)
        .filter((rule) => ruleBacking[rule] === id)
        .sort(),
      lintRules: Object.keys(lintRuleBacking)
        .filter((rule) => lintRuleBacking[rule] === id)
        .sort(),
    }));
}

/**
 * The principles and other backings that `broken` rule ids break, each with only those rules, in
 * the order of {@link listBackedPrinciples}. An id no rule set holds, such as a finding about the
 * checkout itself, backs nothing and is left out.
 */
function listBrokenPrinciples(broken: Iterable<string>): readonly PuniBackedPrinciple[] {
  const ids = new Set(broken);
  return listBackedPrinciples()
    .map((backed) => ({
      ...backed,
      rules: backed.rules.filter((rule) => ids.has(rule)),
      lintRules: [],
    }))
    .filter(({ rules }) => rules.length > 0);
}

/** One line for each principle the findings break: what an agent fixing them should keep to. */
export function formatBrokenPrinciples(broken: Iterable<string>): string {
  return listBrokenPrinciples(broken)
    .map(({ id, title, rules }) => `breaks ${id} (${title}): ${rules.join(', ')}\n`)
    .join('');
}
