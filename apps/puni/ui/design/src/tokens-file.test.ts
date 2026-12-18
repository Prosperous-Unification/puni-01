import { expect, test } from 'bun:test';
import type { PuniToken } from '@puni-monorepo/ui-kit';
import { tokensFile, tokensStylesheet } from './tokens-file';

const meta = {
  source: 'github',
  repo: 'example/kit',
  ref: 'main@00000000',
  package: 'libs/puni/ui/kit',
  paths: { tokens: ['src/theme.css'] },
  components: [],
  synced: '2026-01-01',
} as const;

/** The theme's tokens of `entries`, each a value by its custom property. */
function valueTokens(entries: readonly (readonly [string, string])[]): Map<string, PuniToken> {
  return new Map(entries.map(([cssName, value]) => [cssName, { kind: 'value', value }]));
}

test('[p20] a text size of hyphenated words gets a style with its line height', () => {
  const tokens = new Map<string, PuniToken>(
    [
      ['--font-body', 'sans-serif'],
      ['--font-weight-normal', '400'],
      ['--text-body-sm', '1rem'],
      ['--text-body-sm--line-height', '1.5'],
      ['--text-shadow-sm', '0 1px 1px #0003'],
    ].map(([name = '', value = '']) => [name, { kind: 'value', value }]),
  );
  const { json, leftOut } = tokensFile({
    title: 'PUNI UI',
    tokens,
    meta,
  });
  expect(leftOut).toEqual([]);
  expect(json['type']).toMatchObject({
    groups: [{ styles: [{ name: 'text-body-sm', fontSize: '1rem', lineHeight: '1.5' }] }],
  });
  expect(json['shadow']).toMatchObject({ tokens: [{ name: 'text-shadow-sm' }] });
});

test('[p20] a calc() of two units is left out of tokens.json and kept in tokens.css', () => {
  const tokens = valueTokens([
    ['--font-body', 'sans-serif'],
    ['--font-weight-normal', '400'],
    ['--radius', '0.625rem'],
    ['--radius-sm', 'calc(var(--radius) - 4px)'],
    ['--text-fluid', 'calc(1rem + 2vw)'],
  ]);
  const { leftOut } = tokensFile({ title: 'PUNI UI', tokens, meta });
  expect(leftOut.map(({ token }) => token)).toEqual(['--radius-sm', '--text-fluid']);
  const stylesheet = tokensStylesheet({ title: 'PUNI UI', tokens });
  expect(stylesheet).toContain('  --radius-sm: calc(0.625rem - 4px);');
  expect(stylesheet).toContain('  --text-fluid: calc(1rem + 2vw);');
});

test('[p20] a title of two lines keeps the marker of tokens.css on line one', () => {
  const tokens = valueTokens([['--radius', '4px']]);
  const [first] = tokensStylesheet({ title: 'Team\nDesign', tokens }).split('\n');
  expect(first).toBe('/* Team Design — generated from tokens.json */');
});
