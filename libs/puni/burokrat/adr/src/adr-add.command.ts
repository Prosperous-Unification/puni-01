import { recordAddCommandBinding, recordAddParser } from '@puni-monorepo/shared-records';
import type { PuniAdrCommandBindings } from './contract';
import { adrAdd } from './adr-add';

export const adrAddParser = recordAddParser(adrAdd);

export const adrAddCommandBinding: PuniAdrCommandBindings['burokrat adr add'] =
  recordAddCommandBinding;
