import { describe, expect, test } from 'bun:test';
import { formatScalar, parseFrontMatter } from './front-matter';

describe('[p20] parseFrontMatter', () => {
  test('reads each key: value line between the opening --- lines, values trimmed, in order', () => {
    expect(parseFrontMatter('---\ntitle:  Deploy \r\nread-when: deploying\n---\nbody\n')).toEqual({
      fields: [
        { key: 'title', value: 'Deploy' },
        { key: 'read-when', value: 'deploying' },
      ],
    });
  });

  test.each(['# Deploy\n', '---\ntitle: Deploy\n', '\n---\ntitle: Deploy\n---\n'])(
    '%j has none: absent',
    (text) => {
      expect(parseFrontMatter(text)).toEqual({ problem: 'absent' });
    },
  );

  test('a line that is not key: value is malformed and named', () => {
    expect(parseFrontMatter('---\ntitle: Deploy\njust words\n---\n')).toEqual({
      problem: 'malformed',
      line: 'just words',
    });
  });
});

describe('[p30] a value in quotes', () => {
  test.each([
    ['"One: two"', 'One: two'],
    ['"a \\"b\\""', 'a "b"'],
    ["'it''s'", "it's"],
    ['"open', '"open'],
    ['"a" and "b"', '"a" and "b"'],
    ['plain', 'plain'],
  ])('%s is %s', (written, value) => {
    expect(parseFrontMatter(`---\ntitle: ${written}\n---\n`)).toEqual({
      fields: [{ key: 'title', value }],
    });
  });

  test.each([
    'One: two',
    'Plan:',
    'a #b',
    '- a',
    '[a',
    '{a',
    '*a',
    '&a',
    '!a',
    '|',
    '> a',
    "'a",
    '"a',
    '@a',
    '`a`',
    '%a',
    '? a',
    '',
    ' a',
    'true',
    'Null',
    'no',
    '~',
    '3723e04',
    '0123456',
    '1.5',
    '0x1f',
    'plain words, and more',
    '2031-04-05T10:11:12Z',
    'h_a/u_b/w_c/h_d/m_e/e_f',
    'a:b',
    'it\'s "so"',
    'é — ü',
  ])('%j is written so that YAML and front matter read it as it is', (value) => {
    const line = `title: ${formatScalar(value)}`;
    expect(Bun.YAML.parse(line)).toEqual({ title: value });
    expect(parseFrontMatter(`---\n${line}\n---\n`)).toEqual({ fields: [{ key: 'title', value }] });
  });

  test.each(['plain words, and more', '2031-04-05T10:11:12Z', 'a:b', 'h_a/u_b/w_c'])(
    '%s stays without quotes',
    (value) => {
      expect(formatScalar(value)).toBe(value);
    },
  );
});
