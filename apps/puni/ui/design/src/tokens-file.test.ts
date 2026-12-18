import { expect, test } from 'bun:test';
import type { PuniToken } from '@puni-monorepo/ui-kit';
import { tokensFile } from './tokens-file';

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
    meta: {
      source: 'github',
      repo: 'example/kit',
      ref: 'main@00000000',
      package: 'libs/puni/ui/kit',
      paths: { tokens: ['src/theme.css'] },
      components: [],
      synced: '2026-01-01',
    },
  });
  expect(leftOut).toEqual([]);
  expect(json['type']).toMatchObject({
    groups: [{ styles: [{ name: 'text-body-sm', fontSize: '1rem', lineHeight: '1.5' }] }],
  });
  expect(json['shadow']).toMatchObject({ tokens: [{ name: 'text-shadow-sm' }] });
});
