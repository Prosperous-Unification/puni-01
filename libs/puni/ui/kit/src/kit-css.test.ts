import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const source = import.meta.dir;
const host = join(source, 'stylesheet.test-host.ts');

/** The build of a stylesheet that imports kit.css and adds `classes` to its sources. */
async function buildWithClasses(classes: readonly string[]): Promise<string> {
  const directory = mkdtempSync(join(tmpdir(), 'puni-kit-css-'));
  try {
    const stylesheet = join(directory, 'page.css');
    const sources = classes.join(' ');
    writeFileSync(
      stylesheet,
      `@import ${JSON.stringify(join(source, 'kit.css'))};\n@source inline(${JSON.stringify(sources)});\n`,
    );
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

const probedClasses = ['bg-primary', 'bg-red-500'];
let probeBuild: Promise<string> | undefined;

/** The one build the cases share, started by the first case that asks, never before. */
function probeStylesheet(): Promise<string> {
  probeBuild ??= buildWithClasses(probedClasses);
  return probeBuild;
}

/** Whether `css` holds a rule whose selector is the class `name` alone. */
function hasRuleFor(css: string, name: string): boolean {
  return new RegExp(`(?:^|[\\s,}])\\.${name}\\s*\\{`, 'u').test(css);
}

test('[p20] kit.css offers role colours and no default Tailwind colour', async () => {
  const css = await probeStylesheet();
  expect(probedClasses.map((name) => [name, hasRuleFor(css, name)])).toEqual([
    ['bg-primary', true],
    ['bg-red-500', false],
  ]);
}, 60_000);
