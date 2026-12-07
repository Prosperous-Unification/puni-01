import { recordAddCommandBinding, createRecordAddParser } from '@puni-monorepo/shared-records';
import type { PuniAdrCommandBindings } from './contract';
import { adrAdd } from './adr-add';

export const adrAddParser = createRecordAddParser(adrAdd);

export const adrAddCommandBinding: PuniAdrCommandBindings['burokrat adr add'] =
  recordAddCommandBinding;
