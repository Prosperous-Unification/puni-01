import { expect, test } from 'bun:test';
import { buildKitStylesheet } from './kit-page.test-host';

const probedClasses = ['bg-primary', 'bg-red-500'];
let probeBuild: Promise<string> | undefined;

/** The one build the cases share, started by the first case that asks, never before. */
function probeStylesheet(): Promise<string> {
  probeBuild ??= buildKitStylesheet(probedClasses);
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

// Hosted qualification range fixture.
