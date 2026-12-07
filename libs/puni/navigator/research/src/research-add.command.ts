import { recordAddCommandBinding, recordAddParser } from '@puni-monorepo/shared-records';
import type { PuniResearchCommandBindings } from './contract';
import { researchAdd } from './research-add';

export const researchAddParser = recordAddParser(researchAdd);

export const researchAddCommandBinding: PuniResearchCommandBindings['navigator research add'] =
  recordAddCommandBinding;
