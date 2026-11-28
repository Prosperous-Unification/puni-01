import { DiBag } from 'di-bag';
import { createWikiMapPrinter, createWikiServices } from './wiki-map.feature';

/**
 * The service of `puni burokrat wiki map`; the host supplies the checkout resources and the
 * project sources.
 */
export const burokratWikiModule = DiBag.createBuilder()
  .withServices({ wikiMapPrinter: createWikiMapPrinter })
  .withServices({ burokratWikiServices: createWikiServices })
  .buildModule({
    exportedServiceKeys: ['burokratWikiServices'],
    moduleLabel: 'puni-burokrat-wiki',
  });
