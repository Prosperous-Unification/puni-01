// What the kit's tests render on: kit.css, with the classes a case names added to its sources,
// compiled by stylesheet.test-host.ts in a child process, and a whole page around their markup.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PuniTheme } from './theme-switch';

const source = import.meta.dir;
const host = join(source, 'stylesheet.test-host.ts');

/**
 * The CSS of a stylesheet that imports kit.css and adds `classes` to the sources kit.css names;
 * with none, the CSS of kit.css alone.
 */
export async function buildKitStylesheet(classes: readonly string[] = []): Promise<string> {
  const directory = mkdtempSync(join(tmpdir(), 'puni-kit-css-'));
  try {
    const stylesheet = join(directory, 'page.css');
    const sources =
      classes.length === 0 ? '' : `@source inline(${JSON.stringify(classes.join(' '))});\n`;
    writeFileSync(stylesheet, `@import ${JSON.stringify(join(source, 'kit.css'))};\n${sources}`);
    const child = Bun.spawn([process.execPath, host, stylesheet], {
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [css, errors, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    if (code !== 0) throw new Error(`the stylesheet's build exited ${String(code)}: ${errors}`);
    return css;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/**
 * A whole page of `markup` styled by `css`, with the title and language the page-level axe rules
 * ask for; `theme` sets data-theme on its root.
 */
export function writeKitPage({
  title,
  css,
  markup,
  theme,
}: {
  readonly title: string;
  readonly css: string;
  readonly markup: string;
  readonly theme?: Exclude<PuniTheme, 'system'>;
}): string {
  const root = theme === undefined ? '' : ` data-theme="${theme}"`;
  return `<!doctype html><html lang="en"${root}><head><meta charset="utf-8"><title>${title}</title><style>${css}</style></head><body><main>${markup}</main></body></html>`;
}
