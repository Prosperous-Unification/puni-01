import { parseJson } from '@puni-monorepo/shared-checkout';
import { describeCause } from '@puni-monorepo/shared-failures';
import type { PuniFileSystem } from '@puni-monorepo/shared-ports';
import type { PuniRateCardResource } from './contract';
import { PuniRateCardInvalid, PuniRateCardUnreadable } from './failures';
import { readRateCard } from './rate-card';
import shippedCard from './rate-card.json' with { type: 'json' };

export interface PuniRateCardRequirements {
  readonly fileSystem: PuniFileSystem;
}

/** The shipped card holds list prices, so its costs are API-equivalent, not subscription. */
export function createRateCards({ fileSystem }: PuniRateCardRequirements): PuniRateCardResource {
  return {
    load(path) {
      if (path === undefined)
        return { card: readRateCard(shippedCard, 'shipped'), source: 'shipped' };
      let text;
      try {
        text = fileSystem.readText(path);
      } catch (cause) {
        throw new PuniRateCardUnreadable({
          details: { path, reason: describeCause(cause) },
          cause,
        });
      }
      const parsed = parseJson(text);
      if ('problem' in parsed) {
        throw new PuniRateCardInvalid({
          details: { source: path, problem: parsed.problem },
          cause: parsed.cause,
        });
      }
      return { card: readRateCard(parsed.value, path), source: path };
    },
  };
}
