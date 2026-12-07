import { DiBag } from 'di-bag';
import { createWikiMapPrinter, createWikiServices } from './wiki-map.feature';

export const burokratWikiModule = DiBag.createBuilder()
  .withServices({ wikiMapPrinter: createWikiMapPrinter })
  .withServices({ burokratWikiServices: createWikiServices })
  .buildModule({
    exportedServiceKeys: ['burokratWikiServices'],
    moduleLabel: 'puni-burokrat-wiki',
  });
