import { describe, expect, test } from 'bun:test';
import type { CorjReportBase } from 'caught-object-report-json';
import { describeCause } from './cause';
import { corj, longTextCorj } from './corj';
import { reportFailure } from './report-failure';

/** Credential-shaped samples, built when the tests run so that no file holds one. */
const githubToken = `${['gh', 'p_'].join('')}${'a1B2'.repeat(9)}`;
const passwordLine = `${['pass', 'word'].join('')}=${'hunter2'.repeat(2)}`;

/** `{ cause: { cause: … } }`, `levels` deep. */
function chain(levels: number): unknown {
  let value: unknown = { level: levels };
  for (let level = levels - 1; level >= 0; level -= 1) value = { level, cause: value };
  return value;
}

function diagnosticOf(caught: unknown) {
  const reporting = reportFailure(caught);
  if (!reporting.reported) throw new Error(reporting.reason);
  return reporting.reports.diagnostic;
}

function shapeOf(report: CorjReportBase & { readonly children?: readonly CorjReportBase[] }) {
  return {
    omitted: report.children_omitted,
    children: (report.children ?? []).map((child) => ({
      path: 'path' in child ? child.path : undefined,
      omitted: child.children_omitted,
    })),
  };
}

describe('[p10] the one corj maker', () => {
  const carriers: readonly (readonly [string, () => unknown])[] = [
    ['an Error message', () => new Error(`refused ${githubToken}`)],
    ['a thrown string', () => `refused ${githubToken}`],
    ['an object property', () => ({ note: passwordLine })],
    ['an object with a message', () => ({ message: `refused ${githubToken}` })],
  ];
  const secrets = [githubToken, passwordLine];

  test.each(carriers)('redacts a credential in %s, wherever it is reported', (_name, make) => {
    const texts = [
      describeCause(make()),
      JSON.stringify(corj.makeReport(make())),
      JSON.stringify(diagnosticOf(make())),
    ];
    for (const text of texts) for (const secret of secrets) expect(text).not.toContain(secret);
    expect(texts.every((text) => text.includes('[redacted]'))).toBe(true);
  });

  test('bounds a deep cause chain, and reportFailure cuts it where the maker does', () => {
    const deep = chain(corj.options.maxDepth + 4);
    const made = shapeOf(corj.makeReport(deep));
    expect(made.children).toHaveLength(corj.options.maxDepth);
    expect(made.children.at(-1)?.omitted).toBe('max_depth');
    expect(shapeOf(diagnosticOf(deep))).toEqual(made);
  });

  test('bounds a wide join, and reportFailure cuts it where the maker does', () => {
    const wide = { errors: Array.from({ length: 100 }, (_, index) => ({ index })) };
    const made = shapeOf(corj.makeReport(wide));
    expect(made.children).toHaveLength(corj.options.maxChildren);
    expect(made.omitted).toBe('max_children');
    expect(shapeOf(diagnosticOf(wide))).toEqual(made);
  });

  test('bounds an oversized value, in describeCause too', () => {
    const maxBytes = corj.options.maxReportSize ?? 0;
    const huge = { text: 'x'.repeat(maxBytes * 2) };
    expect(Buffer.byteLength(JSON.stringify(corj.makeReport(huge)))).toBeLessThanOrEqual(maxBytes);
    expect(Buffer.byteLength(describeCause(huge))).toBeLessThan(maxBytes);
  });
});

describe('[p10] scrubbing a long text', () => {
  const filler = 'ok: [node] => task done\n'.repeat(60_000);

  test('scrubs text past corj input limit whole, warning of nothing', () => {
    const warned: unknown[] = [];
    const warn = console.warn;
    console.warn = (...args: unknown[]) => warned.push(args);
    try {
      const text = `${filler}${githubToken}\n${filler}`;
      expect(text.length).toBeGreaterThan(1_000_000);
      const out = longTextCorj.scrubText(text);
      expect(out).not.toContain(githubToken);
      expect(out.length).toBeGreaterThan(1_000_000);
      expect(out.startsWith('ok: [node]')).toBe(true);
      expect(warned).toEqual([]);
      // corj alone withholds it whole, and warns: the noise a long play's log printed.
      expect(corj.scrubText(text)).toBe('[redacted]');
      expect(String(warned[0])).toContain('[caught-object-report-json] stage=limit');
    } finally {
      console.warn = warn;
    }
  });

  test('withholds a line longer than a chunk, whose cut could split a credential', () => {
    const line = `${'x'.repeat(262_140)} ${githubToken}`;
    const out = longTextCorj.scrubText(`${line}\n${filler}`);
    expect(out).not.toContain(githubToken.slice(-12));
    expect(out.startsWith(`[a line of ${String(line.length)} characters, withheld]\n`)).toBe(true);
  });

  test('scrubs a key whose value is on the next line, wherever the chunks fall', () => {
    for (let pad = 0; pad < 40; pad += 1) {
      const text = `${'x'.repeat(262_100 + pad)}\n${['pass', 'word'].join('')}:\n  ${'hunter2'.repeat(2)}\n${filler}`;
      expect(longTextCorj.scrubText(text)).not.toContain('hunter2hunter2');
    }
  });
});
