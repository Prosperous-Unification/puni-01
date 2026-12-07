import type { PuniRateCard, PuniUnpricedReason, PuniUsageTokens } from './contract';
import { usageCategories } from './usage-tokens';

export type PuniTokenPrice =
  | { readonly kind: 'priced'; readonly micros: number }
  | { readonly kind: 'unpriced'; readonly reason: PuniUnpricedReason };

/** Rounded once per category; never priced at zero or at another model's prices. */
export function priceTokens(
  card: PuniRateCard,
  model: string,
  tokens: PuniUsageTokens,
): PuniTokenPrice {
  const entry = card.entries.find((candidate) => candidate.model === model);
  if (entry === undefined) return { kind: 'unpriced', reason: 'unknown-model' };
  let micros = 0;
  for (const category of usageCategories) {
    const count = tokens[category];
    if (count === 0) continue;
    const price = entry.prices[category];
    if (price === undefined) return { kind: 'unpriced', reason: 'missing-category' };
    micros += Math.round(count * price);
  }
  return { kind: 'priced', micros };
}
