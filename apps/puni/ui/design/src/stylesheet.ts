import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { readPuniTokens } from '@puni-monorepo/ui-kit';
import { compile } from '@tailwindcss/node';
import { Scanner } from '@tailwindcss/oxide';

/**
 * kit.css built by Tailwind's compiler, compile of @tailwindcss/node over the candidates Scanner of
 * @tailwindcss/oxide finds in its sources, as the fe's build does, without bun-plugin-tailwind.
 */
async function buildKitStylesheet(kitCss: string): Promise<string> {
  const base = dirname(kitCss);
  const compiler = await compile(readFileSync(kitCss, 'utf8'), {
    base,
    from: kitCss,
    onDependency: () => undefined,
  });
  // `source(none)` on the import of tailwindcss leaves kit.css's own @source rules alone.
  const { root } = compiler;
  const rootSources =
    root === 'none' ? [] : [{ ...(root ?? { base, pattern: '**/*' }), negated: false }];
  const scanner = new Scanner({ sources: [...rootSources, ...compiler.sources] });
  return compiler.build(scanner.scan());
}

/**
 * One `:root` rule in no cascade layer giving each colour role of the kit's theme as light-dark()
 * of its light and its dark value. kit.css holds the roles in Tailwind's theme layer, and tokens.css,
 * which every page loads before bundle.css, declares the same names outside a layer at their light
 * values; a rule outside a layer beats a layered one whatever the order, so without this one a page
 * with no data-theme on a dark device shows light roles under dark: utilities. It matches :root
 * alone, since light-dark() follows the color-scheme of the element a role is used on.
 */
function writeRoleColours({ theme, defaults }: { theme: string; defaults: string }): string {
  const roles = [...readPuniTokens({ theme, defaults })].flatMap(([name, token]) =>
    token.kind === 'colour' ? [`  ${name}: light-dark(${token.light}, ${token.dark});`] : [],
  );
  return [
    "/* The kit's role colours outside any cascade layer, over tokens.css's light values. */",
    ':root {',
    ...roles,
    '}',
    '',
  ].join('\n');
}

/**
 * components/bundle.css: kit.css built, then the kit's role colours outside any cascade layer as
 * its last rule. kit.css makes the palette follow data-theme on any element.
 */
export async function buildBundleStylesheet({
  kitCss,
  themeCss,
  tailwindThemeCss,
}: {
  readonly kitCss: string;
  readonly themeCss: string;
  readonly tailwindThemeCss: string;
}): Promise<string> {
  const built = await buildKitStylesheet(kitCss);
  const roleColours = writeRoleColours({
    theme: readFileSync(themeCss, 'utf8'),
    defaults: readFileSync(tailwindThemeCss, 'utf8'),
  });
  return `${built.trimEnd()}\n\n${roleColours}`;
}
