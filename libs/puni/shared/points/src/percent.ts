import { type } from 'arktype';

/**
 * A score, such as an impact, a chance or a confidence, as a percentage: a whole number from 0 to
 * 100. {@link percentSchemaText} is the one home of that range; {@link percentText} shows one.
 */
export type PuniPercent = number;

export const percentSchemaText = '0 <= number.integer <= 100';

export const percentSchema = type(percentSchemaText);

export function isPercent(value: unknown): value is PuniPercent {
  return percentSchema.allows(value);
}

export function percentText(percent: number): string {
  return `${String(Math.round(percent))}%`;
}

/** A share from 0 to 1 worked out now, as the nearest whole percentage. */
export function roundedPercent(share: number): PuniPercent {
  return Math.round(share * 100);
}

/**
 * A share from 0 to 1 that an older record holds, as a percentage. It keeps its precision, so a judge
 * that compares it with a threshold decides as it did on the old scale.
 */
export function percentOfShare(share: number): number {
  return share * 100;
}

/** An impact from 1 to 10 that an older record holds, as a percentage: `n` is `n × 10`. */
export function percentOfTenths(impact: number): PuniPercent {
  return impact * 10;
}
