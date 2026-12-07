import { recordAddCommandBinding, recordAddParser } from '@puni-monorepo/shared-records';
import type { PuniResearchCommandBindings } from './contract';
import { researchAdd } from './research-add';

/** One research to file, with the options of `recordAddParser`. */
export const researchAddParser = recordAddParser(researchAdd);

/**
 * The `research add` command: its service files the record in `nav/research/` of the records repository,
 * and it prints as `recordAddCommand` of `@puni-monorepo/shared-records` says.
 */
export const researchAddCommandBinding: PuniResearchCommandBindings['navigator research add'] =
  recordAddCommandBinding;
