import { describe, expect, test } from 'bun:test';
import { isPercent, percentOfShare, percentOfTenths, percentText, roundedPercent } from './percent';

describe('[p20] a percentage', () => {
  test('is a whole number from 0 to 100', () => {
    expect([0, 1, 55, 100].map(isPercent)).toEqual([true, true, true, true]);
    expect([-1, 101, 0.5, 79.5, '80', undefined].map(isPercent)).toEqual([
      false,
      false,
      false,
      false,
      false,
      false,
    ]);
  });

  test('shows with a % sign', () => {
    expect([percentText(80), percentText(0)]).toEqual(['80%', '0%']);
  });

  test('of a share worked out now is the nearest whole one', () => {
    expect([roundedPercent(0.666), roundedPercent(1), roundedPercent(0)]).toEqual([67, 100, 0]);
  });

  test('of an older record keeps its precision, so a threshold decides as it did', () => {
    expect(percentOfShare(0.695)).toBeLessThan(70);
    expect(roundedPercent(0.695)).toBe(70);
    expect(percentOfTenths(8)).toBe(80);
  });
});
