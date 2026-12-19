import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { ESLint, Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import configuration, { designRulesDecided, designRulesRule } from '../eslint.config.js';

const root = new URL('../', import.meta.url).pathname;

/** The `puni/design-rules` findings on `text` as a .tsx file, each its message. */
function judge(text: string): readonly string[] {
  return new Linter()
    .verify(
      text,
      [
        {
          files: ['**/*.tsx'],
          languageOptions: {
            parser: tseslint.parser,
            parserOptions: { ecmaFeatures: { jsx: true } },
          },
          plugins: { puni: { rules: { 'design-rules': designRulesRule } } },
          rules: { 'puni/design-rules': 'error' },
        },
      ],
      'page.tsx',
    )
    .map(({ message }) => message);
}

/** The id each message names, in order. */
const idsOf = (messages: readonly string[]) =>
  messages.map((message) => /^design rule ([a-z-]+):/u.exec(message)?.[1] ?? message);

/** For each rule the lint decides, code that breaks it, each part of the rule at least once. */
const planted: Readonly<Record<string, readonly string[]>> = {
  'no-typed-symbols': [
    'export const next = <a>Next →</a>;',
    'export const done = <p>{"Saved ✅"}</p>;',
    'export const meta = <p title="Owner · admin" />;',
  ],
  'one-typeface': [
    'export const a = <h1 className="font-serif" />;',
    "export const b = cn('font-[Inter]');",
  ],
  'theme-scales': [
    'export const a = <div className="p-[18px]" />;',
    "export const b = cn('gap-[10px]', 'md:rounded-[10px]');",
    'export const c = <p className={`text-[13px] ${x}`} />;',
    "const titleClasses = 'leading-[22px] -mt-[2px]';",
  ],
  'theme-colours': [
    'export const a = <div className="bg-red-500" />;',
    "export const b = cva('text-[#ff0000]', { variants: { tone: { light: 'bg-white' } } });",
  ],
  'no-decoration': [
    'export const a = <div className="bg-linear-to-r from-primary to-accent" />;',
    "export const b = cn(open && 'animate-pulse', 'backdrop-blur-sm drop-shadow-lg');",
  ],
  'kit-icons': ['export const a = <svg viewBox="0 0 1 1" />;'],
};

test('[p20] the lint has a planted breach for exactly the rules that name eslint', () => {
  expect(Object.keys(planted).toSorted()).toEqual([...designRulesDecided].toSorted());
});

test.each(Object.entries(planted))('[p20] a breach of %s is reported by its id', (id, sources) => {
  for (const source of sources) {
    const ids = idsOf(judge(source));
    expect([source, ids.length > 0 && ids.every((found) => found === id)]).toEqual([source, true]);
  }
});

test('[p20] a finding names the rule, what breaks it and what to use instead', () => {
  expect(judge('export const a = <div className="hover:p-[18px]" />;')).toEqual([
    expect.stringMatching(/^design rule theme-scales: hover:p-\[18px\] breaks it; take a step /u),
  ]);
});

test("[p20] the kit's own classes, and strings that are no class list, pass", () => {
  expect(
    judge(
      [
        'const buttonVariants = cva("gap-2 rounded-md text-sm font-medium focus-visible:ring-[3px] [&_svg:not([class*=\'size-\'])]:size-4", {',
        "  variants: { size: { default: 'h-9 px-4 py-2 has-[>svg]:px-3' } },",
        '});',
        "export const a = <p className={cn('font-mono text-muted-foreground bg-primary/90', 'w-[calc(var(--spacing)*4.5)]')}>Saved</p>;",
        "export const todo = 'to-do bg-red-500 p-[3px]';",
      ].join('\n'),
    ),
  ).toEqual([]);
});

test('[p20] the lint judges the UI projects, and neither their tests nor other projects', async () => {
  const eslint = new ESLint({
    cwd: root,
    overrideConfigFile: true,
    overrideConfig: configuration as Linter.Config[],
  });
  const ruleAt = async (path: string) => {
    const config: unknown = await eslint.calculateConfigForFile(join(root, path));
    const { rules = {} } = config as { rules?: Record<string, unknown> };
    return [path, rules['puni/design-rules'] !== undefined];
  };
  const judged = [
    'libs/puni/ui/kit/src/components/button.tsx',
    'libs/puni/ui/kit/src/theme-switch.ts',
    'apps/puni/ui/design/src/readme.ts',
  ];
  const free = [
    'libs/puni/ui/kit/src/components/button.test.tsx',
    'apps/puni/user-platform/fe/src/kit/button.tsx',
    'libs/puni/shared/nx/src/graph.ts',
  ];
  expect(await Promise.all([...judged, ...free].map(ruleAt))).toEqual([
    ...judged.map((path) => [path, true]),
    ...free.map((path) => [path, false]),
  ]);
}, 30_000);
