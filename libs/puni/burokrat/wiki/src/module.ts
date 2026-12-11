import { DiBag } from 'di-bag';
import type { PuniServiceTable } from '@puni-monorepo/shared-service';
import type {
  PuniWikiCommandSignatures,
  PuniWikiGlossaryPrinter,
  PuniWikiMapPrinter,
} from './contract';
import { createWikiGlossaryPrinter, createWikiGlossaryServices } from './wiki-glossary.feature';
import { createWikiMapPrinter, createWikiMapServices } from './wiki-map.feature';

function createWikiServices(printers: {
  readonly wikiMapPrinter: PuniWikiMapPrinter;
  readonly wikiGlossaryPrinter: PuniWikiGlossaryPrinter;
}): PuniServiceTable<PuniWikiCommandSignatures> {
  return { ...createWikiMapServices(printers), ...createWikiGlossaryServices(printers) };
}

export const burokratWikiModule = DiBag.createBuilder()
  .withServices({
    wikiMapPrinter: createWikiMapPrinter,
    wikiGlossaryPrinter: createWikiGlossaryPrinter,
  })
  .withServices({ burokratWikiServices: createWikiServices })
  .buildModule({
    exportedServiceKeys: ['burokratWikiServices'],
    moduleLabel: 'puni-burokrat-wiki',
  });
