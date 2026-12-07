import { recordAddCommandBinding, recordAddParser } from '@puni-monorepo/shared-records';
import type { PuniAdrCommandBindings } from './contract';
import { adrAdd } from './adr-add';

/** One decision to file, with the options of `recordAddParser`. */
export const adrAddParser = recordAddParser(adrAdd);

/**
 * The `adr add` command: its service files the record in `bur/adr/` of the records repository,
 * and it prints as `recordAddCommand` of `@puni-monorepo/shared-records` says.
 */
export const adrAddCommandBinding: PuniAdrCommandBindings['burokrat adr add'] =
  recordAddCommandBinding;
